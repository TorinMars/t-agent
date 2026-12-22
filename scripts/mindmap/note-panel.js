// The note of a topic, edited block by block ("Markdown notes" in docs/design/mind-maps.md): each block of the Markdown is drawn, and a click turns that one
// into its source. On a computer it is a panel at the right of the map that follows the selection; on a phone and in touch input a full screen dialog. There
// is no Save button: a block is written to the topic (`editor.setInfo`) when its edit ends, so the map's own autosave and undo carry it.
import { DRAWN, PATHS } from '../h5-shell/Icons.jsx';
import { LIMITS } from './doc.mjs';
import { joinNote, loadMarked, noteRenderer, noteText, renderBlock, splitNote, taskStates } from './note.mjs';
import { COUNTER_FROM, continueLine, indentLines, insertRule, insertTable, leaveBlock, pasteLink, setHeading, toggleCodeBlock, toggleLink, togglePrefix, toggleTask, toggleWrap } from './note-edit.mjs';
import { topicLabel } from './topic-menu.mjs';
import { enhance } from './note-rich.js';

const APPLE = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '');
const WIDTH = { start: 440, min: 320, max: 720, step: 16 };
const EMPTY_MAP = 240; // px of map that stays beside the panel
const SVG_NS = 'http://www.w3.org/2000/svg';
const LIMIT_TEXT = 'A note can hold at most 20,000 characters';

function icon(name, size = 20) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const path = document.createElementNS(SVG_NS, 'path');
  const own = !PATHS[name];
  svg.setAttribute('viewBox', own ? '0 0 24 24' : '0 0 1024 1024');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  if (own) for (const [key, value] of [['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '1.5'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']]) svg.setAttribute(key, value);
  else svg.setAttribute('fill', 'currentColor');
  path.setAttribute('d', own ? DRAWN[name] : PATHS[name]);
  svg.append(path);
  return svg;
}

const shortcut = keys => keys.replace('Mod', APPLE ? 'Cmd' : 'Ctrl');

// The buttons of the toolbar: [id, icon, label, shortcut, edit]. `edit` gets the box's state; 'heading' opens the menu, 'newblock' starts a block.
const TOOLS = [
  ['newblock', 'add', 'New block', '', null],
  ['bold', 'noteBold', 'Bold', 'Mod+B', state => toggleWrap(state, '**')],
  ['italic', 'noteItalic', 'Italic', 'Mod+I', state => toggleWrap(state, '*')],
  ['strike', 'noteStrike', 'Strikethrough', 'Mod+Shift+X', state => toggleWrap(state, '~~')],
  ['code', 'code', 'Inline code', 'Mod+E', state => toggleWrap(state, '`')],
  ['link', 'link', 'Link', 'Mod+K', toggleLink],
  ['heading', 'noteHeading', 'Heading', '', null],
  ['bullet', 'commands', 'Bulleted list', '', state => togglePrefix(state, 'bullet')],
  ['number', 'outline', 'Numbered list', '', state => togglePrefix(state, 'number')],
  ['task', 'noteTask', 'Task list', '', state => togglePrefix(state, 'task')],
  ['quote', 'noteQuote', 'Quote', '', state => togglePrefix(state, 'quote')],
  ['codeblock', 'noteCodeBlock', 'Code block', '', toggleCodeBlock],
  ['table', 'noteTable', 'Table', '', null],
  ['rule', 'noteRule', 'Rule', '', insertRule],
];
const HEADINGS = ['Text', 'Heading 1', 'Heading 2', 'Heading 3'];

// Writes `next` into the box through the editing commands, so the box's own undo keeps every change.
function applyEdit(area, next) {
  const old = area.value;
  if (next.value !== old) {
    let from = 0;
    while (from < old.length && from < next.value.length && old[from] === next.value[from]) from += 1;
    let back = 0;
    while (back < old.length - from && back < next.value.length - from && old[old.length - 1 - back] === next.value[next.value.length - 1 - back]) back += 1;
    if (from && /[\ud800-\udbff]/.test(old[from - 1])) from -= 1; // never half of a character outside the BMP
    if (back && /[\udc00-\udfff]/.test(old[old.length - back])) back -= 1;
    area.setSelectionRange(from, old.length - back);
    const insert = next.value.slice(from, next.value.length - back);
    const done = insert ? document.execCommand('insertText', false, insert) : document.execCommand('delete');
    if (!done || area.value !== next.value) {
      area.value = next.value;
      area.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }
  area.setSelectionRange(next.start, next.end);
}
const stateOf = area => ({ value: area.value, start: area.selectionStart, end: area.selectionEnd });

// `app`: { root, editorView, canvas, newerBar, el, tr, say, copyText, current(), editing() (the screen is the editor), dialog(), openDialog, pushLayers }
export function createNotePanel(app) {
  const { root, editorView, canvas, newerBar, el, tr, say } = app;
  let renderer = null;
  let session = null; // the note shown: { state, side, id, initial, stored, blocks, crlf, dirty, editing, ... }
  let held = null; // the panel over a reload of the map
  let width = WIDTH.start;
  let expanded = false;
  let menu = null;
  let composing = false;

  const sideCapable = () => {
    const input = document.documentElement.dataset.input;
    return matchMedia('(min-width: 900px)').matches && (input ? input !== 'touch' : !matchMedia('(pointer: coarse)').matches);
  };
  function button(name, label, run, props = {}, size = 20) {
    const text = tr(label);
    const node = el('button', { type: 'button', class: 'mm-note-button', 'aria-label': text, title: text, onClick: run, ...props }, icon(name, size));
    node.addEventListener('mousedown', e => e.preventDefault()); // the box keeps the focus and the selection
    return node;
  }

  // ── The panel of a computer ──
  const heading = el('h2', { class: 'mm-note-topic', translate: 'no' });
  const expandButton = button('noteExpand', 'Expand', () => setExpanded(!expanded), { id: 'mm-note-expand' });
  const panel = el('aside', { class: 'mm-note-panel', id: 'mm-note-panel', 'aria-label': tr('Note'), hidden: true },
    el('header', { class: 'mm-note-head' }, heading, expandButton, button('close', 'Close', () => close(), { id: 'mm-note-close' }, 16)));
  const separator = el('div', { class: 'mm-note-separator', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': tr('Resize the note panel'), title: tr('Resize the note panel'), 'aria-valuemin': WIDTH.min, 'aria-valuemax': WIDTH.max, hidden: true });
  const scrim = el('div', { class: 'mm-note-scrim', hidden: true });
  scrim.addEventListener('mousedown', e => e.preventDefault());
  scrim.addEventListener('click', () => setExpanded(false));
  const work = el('div', { class: 'mm-work' });
  canvas.replaceWith(work);
  work.append(canvas, separator, scrim, panel);

  function setWidth(value) {
    const room = Math.max(WIDTH.min, Math.min(WIDTH.max, (work.clientWidth || 1200) - EMPTY_MAP));
    width = Math.round(Math.max(WIDTH.min, Math.min(room, value)));
    work.style.setProperty('--mm-note-width', `${width}px`);
    separator.setAttribute('aria-valuenow', String(width));
  }
  separator.addEventListener('keydown', e => {
    const step = e.key === 'ArrowLeft' ? WIDTH.step : e.key === 'ArrowRight' ? -WIDTH.step : 0;
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    setWidth(width + step);
  });
  separator.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    const from = { x: e.clientX, width };
    const move = event => setWidth(from.width + from.x - event.clientX);
    const stop = () => { separator.removeEventListener('pointermove', move); separator.removeEventListener('pointerup', stop); separator.removeEventListener('pointercancel', stop); };
    separator.setPointerCapture(e.pointerId);
    separator.addEventListener('pointermove', move);
    separator.addEventListener('pointerup', stop);
    separator.addEventListener('pointercancel', stop);
  });

  function setExpanded(on) {
    expanded = on;
    panel.toggleAttribute('data-expanded', on);
    scrim.hidden = !on;
    separator.hidden = on || panel.hidden;
    if (on) { panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); }
    else { panel.removeAttribute('role'); panel.removeAttribute('aria-modal'); }
    const label = tr(on ? 'Back to the side panel' : 'Expand');
    expandButton.setAttribute('aria-label', label);
    expandButton.title = label;
    expandButton.replaceChildren(icon(on ? 'noteShrink' : 'noteExpand'));
    if (session && session.editing) { grow(session.editing.area); session.editing.area.focus(); }
  }

  // ── The note's parts (the same in the panel and in the dialog) ──
  function makeParts(current) {
    current.list = el('div', { class: 'mm-blocks' });
    current.rest = el('div', { class: 'mm-note-rest', 'aria-hidden': 'true' });
    current.body = el('div', { class: 'mm-note-body', id: 'mm-note', translate: 'no' }, current.list, current.rest);
    current.counter = el('p', { class: 'mm-note-counter', role: 'status', translate: 'no', hidden: true });
    current.toolbar = el('div', { class: 'mm-note-toolbar', role: 'toolbar', 'aria-label': tr('Formatting') },
      ...TOOLS.map(([id, name, label, keys]) => {
        const node = button(name, label, () => tool(id), { 'data-tool': id, ...(id === 'heading' ? { 'aria-haspopup': 'menu' } : {}) });
        if (keys) node.title = `${tr(label)} (${shortcut(keys)})`;
        return node;
      }));
    current.toolbar.addEventListener('focusout', e => { if (session === current && current.editing && !keepsEdit(e.relatedTarget)) commit(); });
    current.notice = el('p', { class: 'mm-note-notice', role: 'status', hidden: true });
    // The empty room under the last block: one more block to write in. The press keeps the box focused, so the tap's click arrives before anything is redrawn.
    current.rest.addEventListener('mousedown', e => e.preventDefault());
    current.rest.addEventListener('click', () => editAtEnd());
  }
  const keepsEdit = node => Boolean(node && session && (session.toolbar.contains(node) || (menu && menu.contains(node)) || (session.editing && node === session.editing.area)));

  const nodeById = (state, id) => {
    const walk = node => {
      if (node.id === id) return node;
      for (const child of node.children || []) { const found = walk(child); if (found) return found; }
      return null;
    };
    const { mind } = state.editor;
    return walk(mind.nodeData);
  };
  const selectedId = state => {
    const list = state.editor.mind.currentNodes || [];
    return list.length === 1 && list[0].nodeObj ? list[0].nodeObj.id : null;
  };

  // Draws the note of topic `id` of the session's map (null: no single topic is selected).
  function load(id) {
    const current = session;
    closeMenu();
    current.editing = null;
    const node = id ? nodeById(current.state, id) : null;
    current.id = node ? id : null;
    current.initial = node ? node.note || '' : '';
    current.stored = current.initial;
    current.dirty = false;
    current.counter.hidden = true;
    current.toolbar.hidden = !node;
    current.rest.hidden = !node;
    heading.textContent = node ? topicLabel(node.topic) : tr('Note');
    heading.title = heading.textContent;
    if (!node) {
      current.blocks = [];
      current.list.replaceChildren(el('p', { class: 'mm-note-empty', translate: 'yes', text: tr('Select a topic to see its note') }));
      return;
    }
    const parts = splitNote(renderer, current.initial);
    current.blocks = parts.blocks;
    current.crlf = parts.crlf;
    current.list.replaceChildren(...current.blocks.map(make));
    updateCounter();
  }

  function copyButton(source) {
    const node = button('copy', 'Copy code', async e => {
      e.stopPropagation();
      const ok = await app.copyText(source);
      say(tr(ok ? 'Copied' : 'The code could not be copied'), ok ? 'success' : 'error');
    }, { class: 'mm-note-button mm-code-copy' }, 16);
    node.addEventListener('keydown', e => e.stopPropagation());
    return node;
  }
  function draw(block) {
    const { html, source } = renderBlock(renderer, block);
    const view = block.el;
    view.classList.toggle('mm-block-empty', !block.text.trim());
    view.classList.toggle('mm-block-source', source);
    if (!block.text.trim()) view.replaceChildren(el('p', { class: 'mm-block-hint', translate: 'yes', text: tr('Write Markdown…') }));
    else if (source) view.replaceChildren(el('pre', { class: 'mm-block-raw', text: block.text }));
    else { view.innerHTML = html; enhance(view, { tr, copyButton }); }
  }
  function make(block) {
    block.el = el('div', { class: 'mm-block', tabindex: '0', role: 'group', 'aria-label': tr('Markdown block. Press Enter to edit it.') });
    block.el.addEventListener('click', e => onBlockClick(e, block));
    // A press on another block does not take the focus from the block being edited: that block is drawn again at the click, so nothing moves under the pointer.
    block.el.addEventListener('mousedown', e => { if (session && session.editing && session.editing.block !== block) e.preventDefault(); });
    block.el.addEventListener('keydown', e => {
      if (e.target === block.el && (e.key === 'Enter' || e.key === ' ') && !e.ctrlKey && !e.metaKey) { e.preventDefault(); e.stopPropagation(); startEdit(block); }
    });
    draw(block);
    return block.el;
  }
  function onBlockClick(e, block) {
    const target = e.target.closest ? e.target : block.el;
    if (target.classList.contains('mm-task')) { tick(block, target); return; }
    if (target.closest('button')) return;
    const link = target.closest('a[href]');
    if (link && block.el.contains(link)) { // a link opens (the page's own way, as a link in a topic does); it starts no edit
      e.preventDefault();
      const url = link.getAttribute('href');
      if (typeof OpenLink !== 'undefined' && OpenLink.open(url)) return; // eslint-disable-line no-undef
      window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
    if (session.editing && session.editing.block === block) return;
    startEdit(block);
  }
  // A task box ticked in the drawn note: one character of the source changes.
  function tick(block, box) {
    const index = [...block.el.querySelectorAll('.mm-task')].indexOf(box);
    if (session.editing && !commit()) { draw(block); return; }
    const at = session.blocks.indexOf(block);
    if (at < 0) return;
    const next = toggleTask(block.text, index, source => taskStates(renderer, source));
    if (next === null) { draw(block); return; }
    replace(block, next);
    write(textOf());
    const now = session.blocks[at];
    const again = now && now.el.querySelectorAll('.mm-task')[index];
    if (again) again.focus();
  }

  const grow = area => { area.style.height = 'auto'; area.style.height = `${area.scrollHeight + 2}px`; };
  const reveal = area => { if (area.isConnected) area.scrollIntoView({ block: 'nearest' }); };

  // Turns `block` into its source, with the caret at the end (or at the start, coming from the block above).
  function startEdit(block, caret = 'end') {
    const current = session;
    if (!current) return;
    if (current.editing && current.editing.block === block) return;
    if (current.editing && (!commit() || !current.blocks.includes(block))) return;
    const area = el('textarea', { class: 'mm-input mm-block-input', rows: '1', spellcheck: 'false', 'aria-label': tr('Markdown source of the block'), placeholder: tr('Write Markdown…') });
    area.value = block.text;
    current.editing = { block, area };
    block.el.classList.remove('mm-block-empty', 'mm-block-source');
    block.el.classList.add('mm-block-editing');
    block.el.replaceChildren(area);
    area.addEventListener('input', () => { grow(area); reveal(area); updateCounter(); });
    area.addEventListener('blur', e => {
      // The window losing the focus keeps the box (an address copied elsewhere is pasted into it); so does a step to the toolbar.
      if (session !== current || !current.editing || current.editing.area !== area || document.activeElement === area || keepsEdit(e.relatedTarget)) return;
      commit();
    });
    area.addEventListener('keydown', e => onAreaKey(e, block, area));
    area.addEventListener('compositionstart', () => { composing = true; });
    area.addEventListener('compositionend', () => { composing = false; });
    area.addEventListener('paste', e => {
      const next = pasteLink(stateOf(area), e.clipboardData && e.clipboardData.getData('text/plain'));
      if (next) { e.preventDefault(); applyEdit(area, next); }
    });
    composing = false;
    grow(area);
    area.focus();
    const at = caret === 'start' ? 0 : area.value.length;
    area.setSelectionRange(at, at);
    reveal(area);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', function again() { if (area.isConnected) reveal(area); else window.visualViewport.removeEventListener('resize', again); });
  }
  // Puts an empty block at `index` and edits it. It is not part of the note's text until something is written in it, so the others keep their bytes.
  function insertEmpty(index) {
    const { blocks, list } = session;
    const block = { head: '', text: '', tail: '', token: null, apart: index > 0 };
    const node = make(block);
    list.insertBefore(node, blocks[index] ? blocks[index].el : null);
    blocks.splice(index, 0, block);
    startEdit(block);
  }
  // A new block at the end (the last one when it is empty). What the open box holds is judged by what is typed in it, not by what was last written.
  function editAtEnd() {
    if (!session || !session.id) return;
    const { editing } = session;
    if (editing) {
      if (!typed() && session.blocks[session.blocks.length - 1] === editing.block) { editing.area.focus(); return; }
      if (!commit()) return;
    }
    const last = session.blocks[session.blocks.length - 1];
    if (last.text) insertEmpty(session.blocks.length);
    else startEdit(last);
  }
  // A new block directly below the one being edited (with none, at the end).
  function newBlock() {
    if (!session || !session.id || composing) return;
    closeMenu();
    const { editing, blocks } = session;
    if (!editing) { editAtEnd(); return; }
    const text = typed().replace(/^\n+/, '');
    const at = blocks.indexOf(editing.block);
    if (!text && !editing.block.text) { editing.area.focus(); return; }
    // Where the written text will end: a typed blank line makes several blocks of it, and an open fence takes in those below.
    const span = (block, i) => (i === 0 ? block.head : '') + block.text;
    let end = 0;
    for (let i = 0; i < at; i += 1) end += span(blocks[i], i).length + (blocks[i].tail || '\n\n').length;
    end += (at === 0 ? editing.block.head.length : 0) + text.length;
    if (!commit()) return;
    if (!text) { // the block was emptied and is gone: the new one takes its place
      if (session.blocks.length === 1 && !session.blocks[0].text) startEdit(session.blocks[0]);
      else insertEmpty(Math.min(at, session.blocks.length));
      return;
    }
    let index = 0;
    for (let passed = 0; index < session.blocks.length - 1; index += 1) {
      const length = span(session.blocks[index], index).length;
      if (passed + length >= end) break;
      passed += length + (session.blocks[index].tail || '\n\n').length;
    }
    insertEmpty(index + 1);
  }

  const keyMap = { b: 'bold', i: 'italic', k: 'link', e: 'code' };
  function onAreaKey(e, block, area) {
    if (e.isComposing || e.keyCode === 229) return;
    const mod = APPLE ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    const plain = !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
    const run = next => { if (!next) return false; e.preventDefault(); e.stopPropagation(); applyEdit(area, next); return true; };
    if (mod && !e.altKey) {
      const key = e.key.toLowerCase();
      const id = e.shiftKey ? (key === 'x' ? 'strike' : null) : keyMap[key];
      if (id) { e.preventDefault(); e.stopPropagation(); tool(id); }
      return;
    }
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) { run(indentLines(stateOf(area), e.shiftKey)); return; }
    if (e.key === 'Enter' && plain) {
      const rest = composing ? null : leaveBlock(stateOf(area));
      if (rest === null) { run(continueLine(stateOf(area))); return; }
      e.preventDefault();
      e.stopPropagation();
      area.value = rest;
      newBlock();
      return;
    }
    if (e.key === 'ArrowUp' && plain && area.selectionStart === 0 && area.selectionEnd === 0) move(block, -1);
    else if (e.key === 'ArrowDown' && plain && area.selectionStart === area.value.length && area.selectionEnd === area.value.length) move(block, 1);
    else return;
    e.preventDefault();
  }
  function move(block, step) {
    const next = session.blocks[session.blocks.indexOf(block) + step];
    if (!next || !commit()) return;
    if (session.blocks.includes(next)) startEdit(next, step < 0 ? 'end' : 'start');
  }

  // The toolbar acts on the block being edited; with none, on a new block at the end (or the last one when it is empty).
  function tool(id) {
    if (!session || !session.id || composing) return;
    if (id === 'newblock') { newBlock(); return; }
    if (id === 'heading' && menu) { closeMenu(); return; }
    if (!session.editing) editAtEnd();
    if (!session.editing) return;
    const { area } = session.editing;
    area.focus();
    if (id === 'heading') { openHeadings(); return; }
    closeMenu();
    const edit = id === 'table' ? state => insertTable(state, [tr('Column 1'), tr('Column 2')]) : TOOLS.find(item => item[0] === id)[4];
    applyEdit(area, edit(stateOf(area)));
  }
  function closeMenu() { if (menu) { menu.remove(); menu = null; } }
  function openHeadings() {
    const current = session;
    const anchor = current.toolbar.querySelector('[data-tool="heading"]');
    menu = el('div', { class: 'mm-note-menu', role: 'menu', 'aria-label': tr('Heading') }, ...HEADINGS.map((label, level) => {
      const item = el('button', { type: 'button', class: 'mm-menu-item', role: 'menuitem', text: tr(label), onClick: () => {
        closeMenu();
        if (!current.editing) return;
        current.editing.area.focus();
        applyEdit(current.editing.area, setHeading(stateOf(current.editing.area), level));
      } });
      item.addEventListener('mousedown', e => e.preventDefault());
      return item;
    }));
    menu.addEventListener('keydown', e => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const items = [...menu.children];
      items[(items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
    });
    menu.addEventListener('focusout', e => { if (current.editing && !keepsEdit(e.relatedTarget)) commit(); });
    const host = current.toolbar.parentElement;
    host.append(menu);
    const area = host.getBoundingClientRect();
    const at = anchor.getBoundingClientRect();
    const below = at.bottom - area.top + menu.offsetHeight < area.height;
    Object.assign(menu.style, { left: `${Math.max(8, Math.min(at.left - area.left, area.width - menu.offsetWidth - 8))}px`, top: `${below ? at.bottom - area.top + 4 : at.top - area.top - menu.offsetHeight - 4}px` });
  }

  // ── Writing ──
  const textOf = () => (session.dirty ? noteText(session.blocks, session.crlf) : session.initial);
  const typed = () => session.editing && session.editing.area.value.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  // The note as it would be if the open box were closed now.
  function textNow() {
    const { editing } = session;
    if (!editing || typed() === editing.block.text) return textOf();
    return noteText(session.blocks.map(block => (block === editing.block ? { ...block, text: typed() } : block)), session.crlf);
  }
  function updateCounter() {
    if (!session || !session.id) return;
    const size = textNow().length;
    session.counter.hidden = size <= LIMITS.note * COUNTER_FROM;
    session.counter.textContent = `${size.toLocaleString('en-US')} / ${LIMITS.note.toLocaleString('en-US')}`;
    session.counter.toggleAttribute('data-over', size > LIMITS.note);
  }
  // Puts the note on its topic when it changed; the map's autosave and undo carry it from there.
  function write(text) {
    if (!session.id || text === session.stored) return true;
    if (text.length > LIMITS.note) { say(tr(LIMIT_TEXT), 'error'); return false; }
    const { editor } = session.state;
    let topic = null;
    try { topic = editor.mind.findEle(session.id); } catch { topic = null; }
    if (!topic) return false;
    session.stored = text;
    void editor.setInfo(topic, { note: text });
    return true;
  }
  // Sets a block's text and reads the note again as blocks (a typed blank line makes two, an emptied block goes), drawing only those that changed.
  function replace(block, text) {
    const { blocks, list } = session;
    session.dirty = true;
    block.text = text;
    block.token = null;
    const next = splitNote(renderer, joinNote(blocks)).blocks;
    let from = 0;
    while (from < blocks.length && from < next.length && blocks[from].text === next[from].text && blocks[from] !== block) from += 1;
    let back = 0;
    while (back < blocks.length - from && back < next.length - from && blocks[blocks.length - 1 - back].text === next[next.length - 1 - back].text && blocks[blocks.length - 1 - back] !== block) back += 1;
    const kept = blocks.slice(from, blocks.length - back);
    const fresh = next.slice(from, next.length - back);
    for (let i = 0; i < from; i += 1) { blocks[i].head = next[i].head; blocks[i].tail = next[i].tail; blocks[i].token = next[i].token; }
    for (let i = 0; i < back; i += 1) { const old = blocks[blocks.length - 1 - i]; const now = next[next.length - 1 - i]; old.tail = now.tail; old.token = now.token; old.head = now.head; }
    for (const old of kept) old.el.remove();
    let after = blocks[from - 1] ? blocks[from - 1].el : null;
    for (const now of fresh) { make(now); if (after) after.after(now.el); else list.prepend(now.el); after = now.el; }
    blocks.splice(from, kept.length, ...fresh);
  }
  // Ends the edit of the open box and writes the note. False: the note is over its limit and the box stays open.
  function commit(focusBack = false) {
    if (!session || !session.editing) return true;
    if (textNow().length > LIMITS.note && textNow() !== session.stored) { say(tr(LIMIT_TEXT), 'error'); return false; }
    const { block, area } = session.editing;
    const text = typed();
    closeMenu();
    session.editing = null;
    composing = false;
    const at = session.blocks.indexOf(block);
    block.el.classList.remove('mm-block-editing');
    if (area.isConnected && document.activeElement === area && !focusBack) area.blur();
    if (text !== block.text) replace(block, text);
    else if (!text && session.blocks.length > 1) { block.el.remove(); session.blocks.splice(at, 1); } // a new block left empty
    else draw(block);
    write(textOf());
    session.notice.hidden = true;
    updateCounter();
    const now = session.blocks[Math.min(at, session.blocks.length - 1)];
    if (focusBack && now && now.el.isConnected) now.el.focus();
    return true;
  }
  // Writes what is typed without closing the box (the page is hidden, Mod+S, leaving).
  function flush() {
    if (!session || !session.id) return true;
    const text = textNow();
    if (text !== session.initial) session.dirty = true;
    return write(text);
  }
  const saveNow = () => { if (flush()) { const { saver } = session.state; if (saver) void saver.flush(); } };

  // ── Opening and closing ──
  function focusInto() {
    if (!session.id) { panel.querySelector('#mm-note-close').focus(); return; }
    if (!session.initial.trim()) startEdit(session.blocks[0]);
    else session.blocks[0].el.focus();
  }
  function showTopic(state) {
    requestAnimationFrame(() => {
      if (app.current() !== state || !state.editor) return;
      const topic = state.editor.selected();
      if (!topic || !topic.isConnected) return;
      const view = canvas.getBoundingClientRect();
      const box = topic.getBoundingClientRect();
      if (box.right > view.right || box.left < view.left || box.top < view.top || box.bottom > view.bottom) state.editor.mind.scrollIntoView(topic);
    });
  }
  function openSide(state) {
    session = { state, side: true, editing: null, blocks: [] };
    makeParts(session);
    panel.append(session.toolbar, session.notice, session.body, session.counter);
    panel.hidden = false;
    separator.hidden = false;
    work.setAttribute('data-notes', '');
    setWidth(width);
    load(selectedId(state));
    app.pushLayers();
    showTopic(state);
  }
  function removeSide() {
    closeMenu();
    for (const part of [session.toolbar, session.notice, session.body, session.counter]) part.remove();
    session = null;
    setExpanded(false);
    panel.hidden = true;
    separator.hidden = true;
    work.removeAttribute('data-notes');
  }
  function openFull(state, id) {
    const current = { state, side: false, editing: null, blocks: [] };
    session = current;
    makeParts(current);
    const content = el('div', { class: 'mm-note-dialog' }, current.body, current.counter, current.toolbar);
    const end = () => { if (session === current) { commit(); closeMenu(); session = null; } };
    let handle = null;
    const beforeKey = e => { // before the dialog's own keys
      if (e.isComposing || e.keyCode === 229) return Boolean(current.editing);
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === 'Escape' && menu) closeMenu();
      else if (e.key === 'Escape' && current.editing) commit(true);
      else if (e.key === 'Enter' && mod) commit(true);
      else if (e.key.toLowerCase() === 's' && mod) saveNow();
      else return e.key === 'Tab' && e.target.tagName === 'TEXTAREA';
      e.preventDefault();
      e.stopPropagation();
      return true;
    };
    handle = app.openDialog(tr('Note'), content, [{ label: tr('Done'), keepOpen: true, run: done => { if (commit()) { end(); done(); } } }], { onDismiss: end, beforeKey });
    load(id);
    if (!current.initial.trim()) startEdit(current.blocks[0]);
    else current.blocks[0].el.focus();
    return handle;
  }

  // F4, the More menu and the topic menu.
  function request(state) {
    const topic = state.editor && state.editor.selected();
    const open = () => {
      if (app.current() !== state || !app.editing() || app.dialog()) return;
      if (session && session.side) {
        if (panel.contains(document.activeElement)) { close(); return; }
        follow(state);
        focusInto();
        return;
      }
      if (sideCapable()) { openSide(state); focusInto(); } else if (topic && topic === state.editor.selected()) openFull(state, topic.nodeObj.id);
    };
    if (renderer) { open(); return; }
    // The library is the page's own vendor file, fetched the first time a note is opened; without it the note is edited as plain text.
    loadMarked().then(Marked => { renderer = noteRenderer(Marked); }).catch(() => {}).then(open);
  }
  // Closes the panel or the dialog; false when the open box cannot be written (over the limit). `force`: the map is going away.
  function close({ force = false } = {}) {
    if (!session) return true;
    if (!commit() && !force) return false;
    if (!session.side) { const dialog = app.dialog(); if (dialog) dialog.close(); session = null; return true; }
    const had = panel.contains(document.activeElement) || document.activeElement === document.body;
    const { state } = session;
    removeSide();
    app.pushLayers();
    if (had && app.current() === state && state.editor && app.editing()) state.editor.focus();
    return true;
  }
  // The panel follows the selection, after writing the block being edited.
  function follow(state) {
    if (!session || !session.side || session.state !== state || !state.editor) return;
    const id = selectedId(state);
    if (id === session.id) return;
    if (!commit()) return;
    load(id);
    session.notice.hidden = true;
  }
  // The map changed (undo, redo, a title): the panel draws the note the topic has now.
  function mapChanged(state) {
    if (!session || session.state !== state || !session.id || !state.editor) return;
    const node = nodeById(state, session.id);
    if (!node) { if (!session.editing && session.side) load(selectedId(state)); return; }
    if (session.side) { heading.textContent = topicLabel(node.topic); heading.title = heading.textContent; }
    if ((node.note || '') !== session.stored && !session.editing) load(session.id);
  }
  // The open map is about to be read again: the panel is taken down and what is typed but not written is kept for `editorReady`.
  function hold() {
    if (!session || !session.side) return;
    const { editing } = session;
    const pending = editing && typed() !== editing.block.text ? editing.area.value : null;
    held = { id: session.id, base: session.stored, pending, index: editing ? session.blocks.indexOf(editing.block) : 0, count: session.blocks.length, expanded, map: session.state.id };
    session.editing = null;
    removeSide();
  }
  function editorReady(state) {
    const kept = held;
    held = null;
    if (!kept || kept.map !== state.id || !sideCapable()) return;
    const node = kept.id ? nodeById(state, kept.id) : null;
    if (node) { try { state.editor.mind.selectNode(state.editor.mind.findEle(kept.id)); } catch { /* folded away: nothing to select */ } }
    openSide(state);
    if (kept.id && session.id !== kept.id) load(node ? kept.id : null);
    if (kept.expanded) setExpanded(true);
    if (kept.pending === null) return;
    if (!node) {
      session.list.replaceChildren(el('textarea', { class: 'mm-input mm-note-orphan', readonly: true, rows: '8', 'aria-label': tr('Markdown source of the block') }));
      session.list.firstChild.value = kept.pending;
      session.notice.textContent = tr('The topic of this note is gone. Copy your text before you close the panel.');
    } else {
      const same = (node.note || '') === kept.base;
      if (same && session.blocks.length < kept.count && kept.index <= session.blocks.length) insertEmpty(kept.index); // a new block not yet in the note
      else if (same && session.blocks[kept.index]) startEdit(session.blocks[kept.index]);
      else editAtEnd();
      if (session.editing) applyEdit(session.editing.area, { value: kept.pending, start: kept.pending.length, end: kept.pending.length });
      session.notice.textContent = tr('The map was reloaded. Your text is still in the box and is not saved yet.');
    }
    session.notice.hidden = false;
  }

  // A press outside the panel ends the block's edit first, so the map's buttons and the topic pressed see the note written. The bar that offers a newer
  // version is left out: reloading keeps the box.
  editorView.addEventListener('pointerdown', e => {
    if (!session || !session.side || panel.contains(e.target) || separator.contains(e.target) || newerBar.contains(e.target)) return;
    const had = panel.contains(document.activeElement);
    if (!commit()) return;
    if (had && canvas.contains(e.target) && session.state.editor) session.state.editor.focus();
  }, true);
  newerBar.addEventListener('mousedown', e => e.preventDefault());

  // Keys of the panel. Added before any map is opened, so it runs before the map's own key handler.
  function onKeydown(e) {
    if (!session || !session.side || app.dialog() || (!panel.contains(e.target) && !expanded) || e.isComposing || e.keyCode === 229) return;
    const mod = APPLE ? e.metaKey : e.ctrlKey;
    if (e.key === 'Escape') {
      if (menu) closeMenu();
      else if (session.editing) commit(true);
      else close();
    } else if (e.key === 'F4' || (mod && e.shiftKey && e.key.toLowerCase() === 'n')) close();
    else if (mod && e.key.toLowerCase() === 's') saveNow();
    else if (mod && e.key === 'Enter') commit(true);
    else {
      if (expanded && e.key === 'Tab' && e.target.tagName !== 'TEXTAREA') {
        const items = [...panel.querySelectorAll('button, textarea, a[href], input, [tabindex="0"]')].filter(node => !node.disabled && node.getClientRects().length);
        const edge = e.shiftKey ? items[0] : items[items.length - 1];
        if (document.activeElement === edge || !panel.contains(document.activeElement)) { e.preventDefault(); (e.shiftKey ? items[items.length - 1] : items[0]).focus(); }
      }
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  document.addEventListener('keydown', onKeydown, true);
  const onResize = () => { if (session && session.side) { if (!sideCapable()) close(); else setWidth(width); } };
  window.addEventListener('resize', onResize);

  return {
    request,
    follow,
    mapChanged,
    hold,
    editorReady,
    flush,
    close,
    // A block is open with text that is not in the map yet.
    unsaved: () => Boolean(session && session.id && textNow() !== session.stored),
    // The map's keys are not for the map while the focus is in the panel, or while the panel is a dialog over it.
    holdsFocus: () => Boolean(session && session.side && (expanded || panel.contains(document.activeElement) || document.activeElement === separator)),
    layer: () => (session && session.side ? () => close() : null),
    // The map is closed: the next one starts with the panel's own width.
    mapClosed() { close({ force: true }); if (!held) width = WIDTH.start; },
    destroy() {
      close({ force: true });
      document.removeEventListener('keydown', onKeydown, true);
      window.removeEventListener('resize', onResize);
    },
  };
}
