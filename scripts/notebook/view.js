// The shell notebook view ("Shell notebook: the page" in docs/design/shell-notebook-page.md): a terminal whose history can be edited and run again,
// over the terminal area of a notebook session. The cells are a transcript without boxes (a command after "❯", its result at the right, its output
// under it); the prompt row at the bottom is where the next command is typed. Plain DOM, like the mind map view (the page's React bundle is not
// available to a lazily loaded IIFE). The notebook lives on the engine of the task: this view loads it (GET {base}), follows its stream
// (GET {base}/events) and sends what the person changes (ops, run, interrupt, restart, input, clear). Everything a program printed is drawn with
// textContent; Markdown goes through the page's safe renderer.
import { canReadClipboard, copyText, el, icon, iconButton, lineNode, nameButton, saveFile, textButton, tr } from './dom.js';
import { createDeferredDeletes } from './deletes.mjs';
import { backSurface, closeMenu, openMenu } from './menu.js';
import { applyEvent, createOpQueue, newCellId, normalCell, normalDoc, SOURCE_BYTES } from './ops.mjs';
import { outputWindow, plainStyle, styleAfter } from './sgr.mjs';
import {
  codeNumber, draftOf, fileName, foldLabel, foldOf, ipynbOf, isUnfinished, kernelStatus, lineCount, outputText, programOf, resultOf, rowLine, screenLines, shellTokens,
} from './model.mjs';
import { renderMarkdown } from './markdown.mjs';

const APPLE = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '');
const STREAM_IDLE_MS = 50000; // the server pings every 20 s: this long without a byte means the stream is gone
const RETRY_MS = [1000, 2000, 4000, 8000, 15000];
const DD_MS = 800; // the two presses of D D
const UNDO_MS = 8000;
const CODES = {
  NOTEBOOK_NOT_FOUND: 'This notebook no longer exists',
  TASK_NOT_FOUND: 'This task no longer exists',
  TASK_ARCHIVED: 'The task is archived, so its notebook cannot run or change',
  TASK_HAS_NO_FOLDER: 'The task has no folder for its notebooks',
  CELL_NOT_FOUND: 'That cell no longer exists',
  INVALID_NOTEBOOK_OPS: 'The engine refused a change of the notebook',
  NOTEBOOK_TOO_LARGE: 'The notebook file is larger than 20 MB',
  NOTEBOOK_FILE_UNREADABLE: 'The notebook file cannot be read (it is not a Jupyter notebook)',
  NO_RUNNING_CELL: 'No cell is running',
  INVALID_NOTEBOOK_INPUT: 'The engine refused this input',
  TASK_MOVING: 'The task is being moved; try again when it is done',
  NOTEBOOK_UNSUPPORTED: 'This engine has no shell notebooks yet; it needs an update first',
  NOTEBOOK_FAILED: 'The notebook failed on the engine',
  NETWORK: 'The engine did not answer',
};
const messageOf = error => tr(CODES[error && error.message] || (error && error.message) || 'Unknown error');
const composing = event => Boolean(event.isComposing) || event.keyCode === 229;
const mod = event => event.metaKey !== event.ctrlKey; // Cmd on a Mac, Ctrl elsewhere (either one alone, so an external keyboard works both ways)
const touchInput = () => document.documentElement.getAttribute('data-input') === 'touch';
const busyState = state => state === 'running' || state === 'queued';
// The words of a cell's state, for its name ("Cell 3, code, failed, exit 1").
const STATE_NAMES = {
  running: 'Cell {n}, code, running', queued: 'Cell {n}, code, queued', ok: 'Cell {n}, code, done', stopped: 'Cell {n}, code, stopped', none: 'Cell {n}, code, not run',
};

// options: { api, base, notebookId, title, notify, onTitle, onStatus, onOpenTerminal, onRename, onGone, active, term, undoable, reducedMotion }.
export function mountView(host, options) {
  const { api, base } = options;
  const notify = typeof options.notify === 'function' ? options.notify : () => {};
  const onTitle = typeof options.onTitle === 'function' ? options.onTitle : () => {};
  const onStatus = typeof options.onStatus === 'function' ? options.onStatus : () => {};
  const animate = () => !(typeof options.reducedMotion === 'function' && options.reducedMotion());
  const client = `page-${newCellId()}${newCellId()}`;
  let doc = null;
  let title = String(options.title || '');
  let selected = null; // the id of the selected cell of the transcript
  let commandMode = false; // the focus is on a cell itself
  let active = options.active !== false;
  let destroyed = false;
  let live = false; // the stream is connected
  let everLive = false;
  let lastStatus = '';
  let ddAt = 0;
  let frame = 0;
  let ticker = 0;
  let follow = true; // the view stays at the end while output arrives
  let lastTop = 0;
  let layoutDrawn = ''; // the ids of the transcript as drawn, to know when a cell moved between it and the prompt row
  let rowId = null; // the cell of the prompt row
  const showAll = new Set(); // outputs shown whole
  const opened = new Set(); // long commands and texts the person opened; they stay open while the notebook is open
  const stoppedRun = new Set(); // cells whose failure or stop cancelled the queue of a run: "Run all stopped here"
  const views = new Map(); // cell id -> its view in the transcript
  const dirty = new Map(); // cell id -> the first output line to draw again (Infinity: not the output)

  // ── The frame ──
  host.textContent = '';
  const root = el('div', 'nb-root');
  const banner = el('div', 'nb-banner', { role: 'alert', hidden: true });
  const scroller = el('div', 'nb-scroll');
  const column = el('div', 'nb-col');
  const loading = el('p', 'nb-loading', { text: tr('Loading…') });
  const empty = el('p', 'nb-empty', { hidden: true });
  const list = el('div', 'nb-cells', { role: 'list', 'aria-label': tr('Cells') });
  const shellGone = el('p', 'nb-gone-shell', { hidden: true, text: tr('The shell stopped. Variables and the working folder are gone.') });
  column.append(loading, empty, list, shellGone);
  scroller.append(column);

  const bottom = el('div', 'nb-prompt', { hidden: true });
  const pillHost = el('div', 'nb-pill-host');
  const pill = el('button', 'nb-pill', { type: 'button', text: `↓ ${tr('New output')}`, hidden: true });
  pillHost.append(pill);
  const promptRow = el('div', 'nb-prow');
  const mark = el('span', 'nb-gut', { 'aria-hidden': 'true', text: '❯' });
  const rowCode = el('div', 'nb-code nb-row-code');
  const rowHl = el('pre', 'nb-hl', { 'aria-hidden': 'true', translate: 'no' });
  const rowInput = editorNode('nb-input nb-row-input', 'Command');
  rowCode.append(rowHl, rowInput);
  const addButton = iconButton('nb-row-btn nb-add', 'Add', 'add');
  addButton.setAttribute('aria-haspopup', 'menu');
  const sendButton = iconButton('nb-row-btn nb-send', 'Run', 'play');
  promptRow.append(mark, rowCode, addButton, sendButton);
  const foot = el('div', 'nb-foot');
  const footState = el('span', 'nb-foot-state', { role: 'status' });
  const footCount = el('span', 'nb-foot-count');
  const footSaved = el('span', 'nb-foot-saved');
  const footKeys = el('span', 'nb-foot-keys');
  foot.append(footState, footCount, footSaved, el('span', 'nb-flex'), footKeys);
  bottom.append(pillHost, promptRow, foot);
  const announce = el('div', 'nb-announce', { 'aria-live': 'polite' });
  root.append(banner, scroller, bottom, announce);
  host.append(root);

  // The terminal's own look: its font, size and measured row height (the page passes them, and again when the input mode changes them).
  function setTerminal(term) {
    if (!term) return;
    if (term.font) root.style.setProperty('--nb-mono', term.font);
    if (term.size > 0) root.style.setProperty('--nb-fs', `${term.size}px`);
    if (term.row > 0) root.style.setProperty('--nb-r', `${term.row}px`);
  }
  setTerminal(options.term);
  const rowHeight = () => parseFloat(getComputedStyle(root).getPropertyValue('--nb-r')) || 16;

  function editorNode(className, label) {
    return el('textarea', className, {
      rows: '1', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off', wrap: 'soft', translate: 'no', 'aria-label': tr(label),
    });
  }

  // ── The engine ──
  const queue = createOpQueue({
    send: ops => api.post(`${base}/ops`, { client, ops }),
    onState: () => reportStatus(),
    onRefused: error => { notify(messageOf(error), 'error'); void reload(); },
  });
  const findCell = id => (doc ? doc.cells.find(cell => cell.id === id) : null) || null;
  // The cells shown (a cell being deleted is hidden), split into the transcript and the cell of the prompt row.
  const shown = () => (doc ? doc.cells.filter(cell => !deletes.has(cell.id)) : []);
  function split() {
    const cells = shown();
    const draft = draftOf(cells);
    return { body: draft ? cells.slice(0, -1) : cells, draft };
  }
  const bodyIds = () => split().body.map(cell => cell.id);
  const layoutKey = () => { const { body, draft } = split(); return `${body.map(cell => `${cell.id}:${cell.type}`).join(' ')}|${draft ? draft.id : ''}`; };
  const runnable = cells => cells.filter(cell => cell.type === 'code' && cell.source.trim());

  const deletes = createDeferredDeletes({
    offer: (count, undo, end) => (typeof options.undoable === 'function' && !destroyed
      ? options.undoable(tr(count === 1 ? 'Cell deleted' : `${count} cells deleted`), undo, end, UNDO_MS) : null),
    commit: ids => {
      if (!doc) return;
      // A cell that runs is interrupted only now, when the delete is really sent.
      if (ids.some(id => { const cell = findCell(id); return cell && cell.state === 'running'; })) void interrupt();
      for (const id of ids) queue.push({ op: 'delete', id });
      doc.cells = doc.cells.filter(cell => !ids.includes(cell.id));
      if (!destroyed) renderAll();
    },
    changed: (ids, restored) => {
      if (destroyed) return;
      renderAll();
      if (restored && views.has(ids[ids.length - 1])) command(ids[ids.length - 1]);
    },
  });

  function showBanner(text, retry = false) {
    banner.textContent = '';
    if (!text) { banner.hidden = true; return; }
    banner.append(el('span', 'nb-banner-text', { text }));
    if (retry) {
      const again = textButton('nb-text-btn', 'Try again');
      again.addEventListener('click', () => { showBanner(''); void reload(); });
      banner.append(again);
    }
    banner.hidden = false;
  }

  function status() {
    const kernel = doc ? kernelStatus(doc.kernel, doc.cells) : { text: '', tone: 'idle' };
    const saved = { saved: 'Saved', saving: 'Saving…', retrying: 'Not saved, retrying…' }[queue.state()] || 'Saved';
    return {
      path: doc ? String(doc.path || '') : '', saved, live, everLive, kernel, line: doc ? rowLine(doc.kernel, doc.cells) : '',
      running: Boolean(doc && doc.kernel.state === 'busy'), queued: doc ? doc.kernel.queue.length : 0, code: runnable(split().body).length,
    };
  }
  function reportStatus() {
    if (destroyed) return;
    drawFoot();
    const now = status();
    const text = JSON.stringify(now);
    if (text === lastStatus) return;
    lastStatus = text;
    onStatus(now);
  }
  // The row under the prompt: what the shell does, and the keys (with a pointer).
  function drawFoot() {
    if (!doc) return;
    const kernel = kernelStatus(doc.kernel, doc.cells);
    let text = kernel.text;
    let tone = kernel.tone === 'waiting' ? 'warn' : '';
    if (!live && everLive) { text = 'reconnecting… what you type is kept'; tone = 'warn'; }
    else if (kernel.tone === 'stopped') text = 'shell stopped · the next command starts a new one';
    setText(footState, tr(text));
    footState.dataset.tone = tone;
    const count = shown().filter(cell => cell.source || cell.id !== rowId).length;
    setText(footCount, touchInput() ? `· ${tr(count === 1 ? '1 cell' : `${count} cells`)}` : '');
    setText(footSaved, queue.state() === 'retrying' ? `· ${tr('Not saved, retrying…')}` : '');
    setText(footKeys, tr(commandMode && selected
      ? 'Command mode · Enter edit · A / B add · D D delete · M text · Y code · Z fold'
      : 'Enter runs · Shift+Enter new line · Esc commands'));
  }
  function setText(node, text) { if (node.textContent !== text) node.textContent = text; }

  // After the stream ended: false when the notebook is gone (404: the view says so and the page is told, `onGone`), true otherwise.
  async function stillThere() {
    try {
      const notebook = await api.get(base);
      if (!destroyed) take({ type: 'snapshot', notebook });
      return true;
    } catch (error) {
      if (destroyed) return false;
      if (error.status !== 404) return true;
      loading.hidden = true;
      bottom.hidden = true;
      showBanner(messageOf(error));
      if (typeof options.onGone === 'function') options.onGone();
      return false;
    }
  }
  async function reload() {
    try {
      const notebook = await api.get(base);
      if (destroyed) return;
      take({ type: 'snapshot', notebook });
    } catch (error) {
      if (destroyed) return;
      if (!doc) { loading.hidden = true; showBanner(tr(`Could not load the notebook: ${messageOf(error)}`), error.message !== 'NOTEBOOK_NOT_FOUND'); }
      else notify(tr(`Could not load the notebook: ${messageOf(error)}`), 'error');
    }
  }

  // One event of the stream (or the answer of a GET as a snapshot).
  function take(event) {
    const before = doc ? doc.kernel : null;
    if (event.type === 'cell' && doc && event.patch && (event.patch.state === 'failed' || event.patch.state === 'stopped') && before && before.queue.length) stoppedRun.add(event.id);
    if (event.type === 'cell' && event.patch && busyState(event.patch.state)) stoppedRun.delete(event.id);
    const result = applyEvent(doc, event, { client, keep: id => queue.pending(id), pending: () => queue.pendingOps() });
    if (result.resync) { void reload(); return; }
    doc = result.doc;
    if (event.type === 'snapshot') {
      loading.hidden = true;
      bottom.hidden = false;
      showBanner('');
      if (result.title !== undefined && result.title !== title) { title = result.title; onTitle(title); }
    }
    if (result.cells === 'all' || layoutKey() !== layoutDrawn) {
      renderAll();
      if (result.cells !== 'all') for (const id of result.cells) markDirty(id, result.from && id in result.from ? result.from[id] : Infinity);
    } else {
      for (const id of result.cells) markDirty(id, result.from && id in result.from ? result.from[id] : Infinity);
      if (rowId && result.cells.includes(rowId)) syncRow();
    }
    if (result.kernel) {
      for (const [id, view] of views) if (view.type === 'code') markDirty(id, Infinity);
      maybeFocusInput(before);
      drawGone();
    }
    syncTicker();
    reportStatus();
  }

  // ── The stream: fetch, so the status is seen; reconnects with a backoff, and every connection starts with a snapshot ──
  let streamCtrl = null;
  async function stream() {
    let attempt = 0;
    while (!destroyed) {
      const ctrl = new AbortController();
      streamCtrl = ctrl;
      let idle = 0;
      const touch = () => { clearTimeout(idle); idle = setTimeout(() => ctrl.abort(), STREAM_IDLE_MS); };
      let missing = false;
      let ended = false;
      try {
        const res = await fetch(`${base}/events`, { headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'text/event-stream' }, cache: 'no-store', signal: ctrl.signal });
        if (res.status === 404) missing = true;
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        live = true;
        everLive = true;
        attempt = 0;
        reportStatus();
        touch();
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let data = [];
        for (;;) {
          const { value, done } = await reader.read();
          if (done) ended = true;
          if (done || destroyed) break;
          touch();
          buffer += decoder.decode(value, { stream: true });
          let cut = buffer.indexOf('\n');
          while (cut >= 0) {
            const line = buffer.slice(0, cut).replace(/\r$/, '');
            buffer = buffer.slice(cut + 1);
            if (line === '') {
              if (data.length) {
                let event = null;
                try { event = JSON.parse(data.join('\n')); } catch { event = null; }
                data = [];
                if (event) take(event);
              }
            } else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
            cut = buffer.indexOf('\n');
          }
        }
      } catch { /* a dropped connection: tried again below */ }
      clearTimeout(idle);
      if (destroyed) return;
      live = false;
      reportStatus();
      // An ended stream may mean the row was deleted (the engine ends it normally then): the GET says whether the notebook is still there.
      if (missing || ended) {
        const still = await stillThere();
        if (destroyed) return;
        if (!still) return;
      }
      await new Promise(resolve => setTimeout(resolve, RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]));
      attempt += 1;
    }
  }

  // ── Following the end ──
  const atEnd = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 24;
  function toEnd() {
    scroller.scrollTop = scroller.scrollHeight;
    lastTop = scroller.scrollTop;
    pill.hidden = true;
  }
  // Only a scroll upwards by the person stops the following: what arrives between our own scroll and its event must not.
  scroller.addEventListener('scroll', () => {
    if (atEnd()) { follow = true; pill.hidden = true; }
    else if (scroller.scrollTop < lastTop - 1) follow = false;
    lastTop = scroller.scrollTop;
  }, { passive: true });
  pill.addEventListener('click', () => { follow = true; toEnd(); });
  function grew(output) {
    if (follow) toEnd();
    else if (output && !atEnd()) pill.hidden = false;
  }
  // An output that shrank to its last lines can leave nothing below: the pill goes then.
  const endSizes = new ResizeObserver(() => { if (destroyed) return; if (follow) toEnd(); else if (atEnd()) pill.hidden = true; });
  endSizes.observe(column);
  endSizes.observe(scroller);

  // ── Drawing ──
  function markDirty(id, from) {
    const before = dirty.has(id) ? dirty.get(id) : Infinity;
    dirty.set(id, Math.min(before, from));
    if (!frame) frame = requestAnimationFrame(drawDirty);
  }
  function drawDirty() {
    frame = 0;
    if (destroyed || !doc) return;
    const work = [...dirty];
    dirty.clear();
    let output = false;
    for (const [id, from] of work) {
      const cell = findCell(id);
      const view = views.get(id);
      if (!cell || !view) continue;
      if (view.type !== cell.type) { renderAll(); return; }
      view.update(cell, from);
      if (from !== Infinity) output = true;
    }
    grew(output);
  }

  // Every cell of the transcript, in the notebook's order. A cell's elements are kept (a focused editor keeps its focus and caret).
  function renderAll() {
    if (!doc) return;
    const focused = document.activeElement;
    const rowHadFocus = focused === rowInput;
    const caret = [rowInput.selectionStart, rowInput.selectionEnd];
    const wasRow = rowId;
    const { body, draft } = split();
    const ids = new Set(body.map(cell => cell.id));
    let lostFocus = null; // the id of a removed cell that had the focus
    for (const [id, view] of views) {
      const cell = findCell(id);
      if (ids.has(id) && cell.type === view.type) continue;
      if (view.item.contains(focused)) lostFocus = id;
      view.item.remove();
      views.delete(id);
      foldSizes.unobserve(view.type === 'code' ? view.hl : view.md);
    }
    let ref = list.firstChild;
    for (const cell of body) {
      let view = views.get(cell.id);
      if (!view) { view = makeCell(cell); views.set(cell.id, view); }
      if (view.item === ref) ref = ref.nextSibling;
      else list.insertBefore(view.item, ref);
      // The lines are drawn for a new cell and after a new snapshot; the lines an output event changes (in place) come through markDirty.
      view.update(cell, view.drawn && view.drawn.lines === cell.lines && view.drawn.all === showAll.has(cell.id) ? Infinity : 0);
    }
    layoutDrawn = layoutKey();
    if (selected && !ids.has(selected)) { selected = null; commandMode = false; }
    for (const [id, view] of views) view.select(id === selected);
    syncRow();
    // The focus follows a cell that moved between the transcript and the prompt row. A command that was run moves up without it (the next one is
    // typed in the row); one that another device pushed up while it was being typed keeps the cursor.
    const moved = wasRow && ids.has(wasRow) ? findCell(wasRow) : null;
    if (rowHadFocus && moved && moved.state === 'idle' && moved.count === null) {
      const view = views.get(wasRow);
      if (view && view.input) { view.input.focus({ preventScroll: true }); view.input.setSelectionRange(...caret); }
    } else if (lostFocus && draft && draft.id === lostFocus) rowInput.focus({ preventScroll: true });
    else if (focused && focused !== document.activeElement && focused.isConnected) focused.focus({ preventScroll: true });
    empty.hidden = body.length > 0 || Boolean(draft && draft.source);
    setText(empty, tr(touchInput() ? 'Type a command, then press Run' : 'Type a command and press Enter'));
    drawGone();
    reportStatus();
    grew(false);
  }
  function drawGone() {
    shellGone.hidden = !(doc && doc.kernel.state === 'stopped' && doc.cells.some(cell => cell.type === 'code' && cell.count !== null));
  }

  // The prompt row shows the draft, or nothing.
  function syncRow() {
    const { draft } = split();
    rowId = draft ? draft.id : null;
    const source = draft ? draft.source : '';
    if (rowInput.value !== source) setValue(rowInput, source);
    highlight(rowHl, rowInput.value);
  }
  function setValue(input, value) {
    if (document.activeElement === input) {
      const start = input.selectionStart;
      const end = input.selectionEnd;
      input.value = value;
      input.setSelectionRange(Math.min(start, value.length), Math.min(end, value.length));
    } else input.value = value;
  }
  function highlight(node, source) {
    node.textContent = '';
    for (const run of shellTokens(source)) {
      if (!run.kind) node.append(document.createTextNode(run.text));
      else node.append(el('span', `nb-tok-${run.kind}`, { text: run.text }));
    }
    node.append(document.createTextNode('\u200b')); // a last empty line still has its height
  }

  // The selected cell: `focus` moves the focus to the cell itself (command mode).
  function select(id) {
    selected = id;
    for (const [other, view] of views) view.select(other === id);
    reportStatus();
  }
  function command(id) {
    const view = views.get(id);
    if (!view) return;
    select(id);
    view.cell.focus({ preventScroll: true });
    view.item.scrollIntoView({ block: 'nearest' });
  }
  function setCommandMode(on) {
    if (commandMode === on) return;
    commandMode = on;
    announce.textContent = on ? tr('Command mode') : '';
    drawFoot();
  }
  const neighbour = (id, step) => { const ids = bodyIds(); return ids[ids.indexOf(id) + step] || null; };
  // The cursor goes to the cell before or after; past the last one is the prompt row.
  function move(id, step) {
    const next = neighbour(id, step);
    if (!next) { if (step > 0) focusRow(); return; }
    const view = views.get(next);
    if (view.type === 'markdown') command(next);
    else focusEditor(next, { end: step < 0 });
  }
  function focusRow() {
    select(null);
    rowInput.focus({ preventScroll: true });
    follow = true;
    toEnd();
  }
  function focusEditor(id, { end = true } = {}) {
    const view = views.get(id);
    if (!view) { if (id === rowId) focusRow(); return; }
    if (view.type === 'markdown') { editText(id); return; }
    view.input.focus({ preventScroll: true });
    const at = end ? view.input.value.length : 0;
    view.input.setSelectionRange(at, at);
    view.item.scrollIntoView({ block: 'nearest' });
  }

  // ── One cell ──
  function makeCell(first) {
    const { id, type } = first;
    const item = el('div', 'nb-item', { role: 'listitem' });
    const gap = el('div', 'nb-gap');
    const insert = el('div', 'nb-insert');
    const addCode = textButton('nb-insert-btn', '+ Code');
    const addText = textButton('nb-insert-btn', '+ Text');
    addCode.tabIndex = -1;
    addText.tabIndex = -1;
    addCode.addEventListener('click', () => insertBefore(id, 'code'));
    addText.addEventListener('click', () => insertBefore(id, 'markdown'));
    insert.append(addCode, el('span', '', { 'aria-hidden': 'true', text: '·' }), addText);
    gap.append(insert);
    const cell = el('div', 'nb-cell', { tabindex: '0', role: 'group', 'data-type': type, 'data-id': id });
    const view = { id, type, item, cell, styleAt: { index: 0, style: plainStyle() } };
    item.append(gap, cell);

    const controls = el('span', 'nb-ctl');
    const more = iconButton('nb-ctl-btn nb-more', 'Cell menu', 'taskMore', 16);
    more.setAttribute('aria-haspopup', 'menu');
    more.addEventListener('click', () => cellMenu(id, more));
    if (type === 'code') {
      view.run = iconButton('nb-ctl-btn nb-run', 'Run', 'play');
      view.run.addEventListener('click', () => {
        const now = findCell(id);
        if (now && busyState(now.state)) void interrupt();
        else runInPlace(id);
      });
      controls.append(view.run);
    }
    controls.append(more);
    const right = el('span', 'nb-right');
    right.append(controls);

    const line = el('div', 'nb-first');
    let shownSource = null;
    if (type === 'code') {
      // The editor: a textarea over its own highlighted copy (same font and wrapping), so the colours never change what is typed.
      view.code = el('div', 'nb-code');
      view.hl = el('pre', 'nb-hl', { 'aria-hidden': 'true', translate: 'no' });
      view.input = editorNode('nb-input', 'Shell commands');
      view.code.append(view.hl, view.input);
      view.meta = el('span', 'nb-meta', { translate: 'no' });
      right.append(view.meta);
      line.append(el('span', 'nb-gut', { 'aria-hidden': 'true', text: '❯' }), view.code, right);
      foldRow(view, id);
      view.full = el('div', 'nb-full', { hidden: true });
      view.note = el('div', 'nb-note', { hidden: true });
      view.output = el('div', 'nb-output', { hidden: true });
      view.lines = el('div', 'nb-lines', { translate: 'no' });
      view.output.append(view.lines);
      view.stopped = el('div', 'nb-dim nb-stopped-here', { hidden: true, text: tr('Run all stopped here') });
      cell.append(line, view.foldRow, view.full, view.note, view.output, view.stopped);
      bindEditor(view, id);
      foldBoxes.set(view.hl, view);
      foldSizes.observe(view.hl);
    } else {
      view.md = el('div', 'nb-md markdown-body', { translate: 'no' });
      // The rendered text in a box that is cut at the fold; a click into folded text (not on a link) opens it, a double-click edits.
      view.mdBox = el('div', 'nb-md-box');
      view.mdBox.append(view.md);
      view.mdBox.addEventListener('dblclick', () => editText(id));
      view.mdBox.addEventListener('click', event => {
        if (!cell.hasAttribute('data-folded') || event.target.closest('a')) return;
        opened.add(id);
        applyFold(view);
      });
      view.editor = el('div', 'nb-text-editor', { hidden: true });
      view.input = editorNode('nb-input nb-md-input', 'Text (Markdown)');
      view.input.setAttribute('spellcheck', 'true');
      view.editor.append(view.input, el('span', 'nb-tag', { text: tr('text') }));
      line.append(view.mdBox, view.editor, right);
      cell.append(line, foldRow(view, id));
      bindEditor(view, id);
      foldBoxes.set(view.md, view);
      foldSizes.observe(view.md);
      const grow = () => { view.input.style.height = '0'; view.input.style.height = `${view.input.scrollHeight}px`; };
      view.input.addEventListener('input', grow);
      view.input.addEventListener('focus', grow);
      view.input.addEventListener('blur', () => {
        if (destroyed || !view.item.isConnected) return;
        view.editor.hidden = true;
        view.mdBox.hidden = false;
        cell.removeAttribute('data-editing');
        view.drawText(findCell(id));
        applyFold(view, { edited: true }); // text just written stays open when it is long
      });
    }

    let selectedByTap = false;
    cell.addEventListener('pointerdown', () => { selectedByTap = selected === id; });
    cell.addEventListener('click', event => {
      if (event.target.closest('button, input, textarea, a, label, .nb-stdin')) return;
      if (window.getSelection && String(window.getSelection())) return; // text was marked: left as it is
      // On a touch screen the first tap selects; a second tap on a text edits it.
      if (touchInput() && type === 'markdown' && selectedByTap) { editText(id); return; }
      select(id);
      cell.focus({ preventScroll: true });
    });
    cell.addEventListener('focusin', event => {
      // A finger on the input of a running command: selecting the cell would grow its first row and move the field from under the tap.
      if (touchInput() && event.target.closest('.nb-stdin')) { setCommandMode(false); return; }
      if (selected !== id) select(id);
      setCommandMode(event.target === cell);
    });
    cell.addEventListener('keydown', event => commandKey(event, id));

    view.select = on => { cell.toggleAttribute('data-selected', on); };
    view.drawText = now => {
      if (!now || type !== 'markdown' || !view.editor.hidden) return;
      view.md.textContent = '';
      cell.setAttribute('aria-label', tr(`Cell ${doc.cells.findIndex(entry => entry.id === id) + 1}, text`));
      if (!now.source.trim()) { view.md.append(el('p', 'nb-md-empty', { text: tr('Empty text cell') })); return; }
      renderMarkdown(view.md, now.source);
    };
    view.update = (now, from) => {
      if (now.source !== shownSource) {
        shownSource = now.source;
        if (view.input.value !== now.source) setValue(view.input, now.source);
        if (type === 'code') highlight(view.hl, view.input.value);
        else view.drawText(now);
        foldSoon(view);
      }
      if (type !== 'code') return;
      const result = resultOf(now, { now: Date.now() });
      cell.dataset.state = now.state;
      cell.dataset.tone = result.tone;
      drawResult(view, result);
      drawName(view, now, result);
      const busy = busyState(now.state);
      if (view.run.dataset.busy !== String(busy)) {
        view.run.dataset.busy = String(busy);
        view.run.replaceChildren(icon(busy ? 'stopSquare' : 'play', busy ? 11 : 14));
        nameButton(view.run, busy ? 'Stop' : 'Run');
      }
      view.stopped.hidden = !stoppedRun.has(now.id);
      const all = showAll.has(now.id);
      if (from !== Infinity) {
        drawLines(view, now, from);
        view.drawn = { lines: now.lines, all: showAll.has(now.id) };
      }
      drawExtras(view, now);
      drawStdin(view, now);
    };
    return view;
  }

  function drawResult(view, result) {
    const text = result.parts.map(part => tr(part)).join(' · ');
    const tip = result.title.map(part => tr(part)).join(' · ');
    if (view.meta.title !== tip) view.meta.title = tip;
    if (!result.spin) { view.spinner = null; if (view.meta.textContent !== text || view.meta.children.length !== 1) view.meta.replaceChildren(...(text ? [el('span', 'nb-meta-text', { text })] : [])); return; }
    if (!view.spinner) {
      view.spinner = el('span', 'nb-spinner', { 'aria-hidden': 'true' });
      view.meta.replaceChildren(view.spinner, el('span', 'nb-meta-text'));
    }
    setText(view.meta.lastChild, text);
  }
  // "Cell 3, code, failed, exit 1": the cell's position among the code cells and how it ended.
  function drawName(view, cell, result) {
    const n = codeNumber(shown(), cell.id);
    const text = result.tone === 'failed'
      ? (Number.isInteger(cell.exit) ? `Cell ${n}, code, failed, exit ${cell.exit}` : `Cell ${n}, code, failed`)
      : STATE_NAMES[result.tone].replace('{n}', n);
    view.cell.setAttribute('aria-label', tr(text));
  }

  function bindEditor(view, id) {
    const input = view.input;
    input.addEventListener('focus', () => {
      applyFold(view); // the editor's focus opens a folded cell at once, so nothing is typed into hidden lines
      view.cell.setAttribute('data-editing', '');
      follow = atEnd();
    });
    input.addEventListener('blur', () => { view.cell.removeAttribute('data-editing'); });
    input.addEventListener('input', () => {
      if (!setSource(id, input.value)) return;
      if (view.type === 'code') highlight(view.hl, input.value);
    });
    input.addEventListener('keydown', event => editKey(event, id, view));
  }
  function setSource(id, value) {
    const cell = findCell(id);
    if (!cell) return false;
    if (new Blob([value]).size > SOURCE_BYTES) { notify(tr('A cell can hold at most 1 MB of text; this change is not saved'), 'error'); return false; }
    cell.source = value;
    queue.edit(id, value);
    reportStatus();
    return true;
  }

  // ── Folding long commands and texts ("Long cells fold" in docs/design/shell-notebook-page.md) ──
  // The screen lines are measured on the drawn text (the highlighted copy of a command, the rendered text), so a long line counts as the lines it
  // wraps to. A ResizeObserver sees every change of that size. Folding only cuts the box around the text (CSS max-height).
  const foldBoxes = new WeakMap(); // the measured element -> its view
  const foldSizes = new ResizeObserver(entries => {
    if (destroyed) return;
    const seen = new Set();
    for (const entry of entries) { const view = foldBoxes.get(entry.target); if (view && views.get(view.id) === view) seen.add(view); }
    for (const view of seen) applyFold(view);
  });
  let foldFrame = 0;
  const foldWaiting = new Set();
  function foldSoon(view) {
    foldWaiting.add(view);
    if (!foldFrame) foldFrame = requestAnimationFrame(() => {
      foldFrame = 0;
      for (const one of foldWaiting) if (views.get(one.id) === one) applyFold(one);
      foldWaiting.clear();
    });
  }
  function measureLines(view) {
    const box = view.type === 'code' ? view.hl : view.md;
    if (!box.isConnected || (view.type === 'markdown' && !view.editor.hidden)) return null;
    const lineHeight = parseFloat(getComputedStyle(box).lineHeight) || rowHeight();
    return screenLines(box.scrollHeight, lineHeight);
  }
  function applyFold(view, { edited = false } = {}) {
    const cell = findCell(view.id);
    if (!cell) return;
    const size = measureLines(view);
    if (size !== null) view.foldLines = size;
    const lines = view.foldLines === undefined ? lineCount(cell.source) : view.foldLines; // not laid out yet: the text's own lines
    const writing = view.type === 'markdown' && !view.editor.hidden;
    const state = foldOf(lines, { opened: opened.has(view.id), focused: document.activeElement === view.input || edited });
    if (state.hold) opened.add(view.id);
    const folded = state.folded && !writing;
    view.cell.toggleAttribute('data-folded', folded);
    view.foldRow.hidden = !state.long || writing;
    view.foldBtn.setAttribute('aria-expanded', folded ? 'false' : 'true');
    setText(view.foldBtn, tr(foldLabel(folded, cell.source, lines)));
  }
  // Show all / Show less, Z in command mode.
  function toggleFold(id) {
    const view = views.get(id);
    if (!view || view.foldRow.hidden) return;
    const wasFolded = view.cell.hasAttribute('data-folded');
    if (wasFolded) opened.add(id); else opened.delete(id);
    follow = false;
    applyFold(view);
    if (!wasFolded && view.cell.hasAttribute('data-folded')) view.foldRow.scrollIntoView({ block: 'nearest' });
  }
  // The dim row "Show all 42 lines" / "Show less" under a long command or text.
  function foldRow(view, id) {
    view.foldRow = el('div', 'nb-dim nb-fold', { hidden: true });
    view.foldBtn = el('button', 'nb-dim-btn', { type: 'button', 'aria-expanded': 'true' });
    view.foldBtn.addEventListener('click', () => toggleFold(id));
    view.foldRow.append(view.foldBtn);
    return view.foldRow;
  }

  // The output of a command: the last lines (all of them on Show all), drawn from the first changed line on.
  function drawLines(view, cell, from) {
    const lines = cell.lines;
    const win = outputWindow(lines.length, cell.dropped, showAll.has(cell.id));
    const out = view.out;
    if (view.styleAt.index > from) view.styleAt = { index: 0, style: plainStyle() };
    let start = from;
    if (!out || out.start !== win.start || from < out.start) {
      view.lines.textContent = '';
      start = win.start;
    } else {
      const keep = Math.max(0, Math.min(from, out.end) - out.start);
      while (view.lines.childNodes.length > keep) view.lines.lastChild.remove();
      start = out.start + keep;
    }
    let style = view.styleAt.index <= start ? styleAfter(lines, view.styleAt.index, start, view.styleAt.style) : styleAfter(lines, 0, start);
    const fragment = document.createDocumentFragment();
    for (let i = start; i < win.end; i++) {
      if (i === win.end - 1) view.styleAt = { index: i, style };
      const drawn = lineNode(lines[i], style);
      fragment.append(drawn.node);
      style = drawn.end;
    }
    view.lines.append(fragment);
    view.out = { start: win.start, end: win.end };
  }
  // What goes with the lines: "… 260 earlier lines · Show all · Download", the full-screen line, whether there is an output at all.
  function drawExtras(view, cell) {
    const win = outputWindow(cell.lines.length, cell.dropped, showAll.has(cell.id));
    view.output.hidden = !cell.lines.length && !view.stdin;
    view.output.toggleAttribute('data-failed', view.cell.dataset.tone === 'failed');
    const all = showAll.has(cell.id);
    if (!view.noteParts) {
      const count = el('span', 'nb-out-count');
      const toggle = textButton('nb-dim-btn nb-show-all', 'Show all');
      toggle.addEventListener('click', () => {
        if (showAll.has(cell.id)) showAll.delete(cell.id); else showAll.add(cell.id);
        view.out = null;
        view.drawn = null;
        follow = false;
        markDirty(cell.id, 0);
      });
      const download = textButton('nb-dim-btn nb-download', 'Download');
      download.addEventListener('click', () => {
        const now = findCell(cell.id);
        if (now) saveFile(`${fileName(doc.path, 'notebook').replace(/\.ipynb$/i, '')}-cell-${codeNumber(doc.cells, cell.id)}.txt`, outputText(now.lines), 'text/plain;charset=utf-8');
      });
      const dots = () => el('span', 'nb-dot', { 'aria-hidden': 'true', text: '·' });
      view.noteParts = { count, toggle, download, first: dots(), second: dots() };
      view.note.append(count, view.noteParts.first, toggle, view.noteParts.second, download);
    }
    const { count, toggle, first, second } = view.noteParts;
    view.note.hidden = !(win.windowed || (all && win.dropped));
    if (!view.note.hidden) {
      const earlier = win.total - win.shown;
      const text = all ? (win.dropped ? tr(`The first ${win.dropped.toLocaleString('en-US')} lines were not kept`) : '')
        : tr(`… ${earlier.toLocaleString('en-US')} earlier lines`);
      setText(count, text);
      count.hidden = !text;
      toggle.hidden = !(win.windowed && (all || win.start > 0));
      setText(toggle, tr(all ? 'Show less' : 'Show all'));
      first.hidden = count.hidden || toggle.hidden;
      second.hidden = count.hidden && toggle.hidden;
    }
    // A program that draws a full screen (vim, htop, less): it was stopped; a terminal of the task can run it.
    const fullKey = cell.state === 'fullscreen' ? `${cell.program || ''}\n${cell.source}` : null;
    if (view.fullKey === fullKey) return;
    view.fullKey = fullKey;
    view.full.textContent = '';
    view.full.hidden = cell.state !== 'fullscreen';
    if (cell.state !== 'fullscreen') return;
    // The engine names the program ("The program" when it could not tell); an older answer without it: the first word of the command.
    const program = cell.program && cell.program !== 'The program' ? cell.program : cell.program ? '' : programOf(cell.source);
    view.full.append(el('span', 'nb-full-text', { text: program ? tr(`${program} draws a full screen, which a cell cannot show. It was stopped.`) : tr('This program draws a full screen, which a cell cannot show. It was stopped.') }));
    if (typeof options.onOpenTerminal === 'function') {
      const open = textButton('nb-link nb-open-terminal', 'Open in a terminal');
      open.addEventListener('click', () => options.onOpenTerminal({ program }));
      view.full.append(el('span', 'nb-dot', { 'aria-hidden': 'true', text: ' · ' }), open);
    }
  }

  // The input of a running command stands at the end of its output, after what it asked: a field without a box. It shows while the command seems
  // to wait (`waiting_input`), or when "Send input" of the cell's menu asked for it. Enter sends.
  function drawStdin(view, cell) {
    const running = cell.state === 'running' && doc.kernel.running === cell.id;
    if (!running) view.wantsInput = false;
    const show = running && (view.wantsInput || doc.kernel.waiting_input || Boolean(view.stdin && view.stdin.field.value));
    if (!show) {
      if (view.stdin) {
        const had = view.stdin.box.contains(document.activeElement);
        view.stdin.box.remove();
        view.stdin = null;
        view.lines.removeAttribute('data-inline');
        if (had) view.cell.focus({ preventScroll: true });
      }
      view.output.hidden = !cell.lines.length;
      return;
    }
    if (!view.stdin) {
      const box = el('form', 'nb-stdin', { autocomplete: 'off' });
      const ask = el('span', 'nb-stdin-ask', { translate: 'no' });
      const field = el('input', 'nb-stdin-input', { type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': tr('Input for the running command'), enterkeyhint: 'send' });
      const hide = textButton('nb-hide', 'Hide what I type');
      hide.setAttribute('aria-pressed', 'false');
      hide.addEventListener('click', () => {
        const on = field.type !== 'password';
        field.type = on ? 'password' : 'text';
        hide.setAttribute('aria-pressed', String(on));
        field.focus({ preventScroll: true });
      });
      box.append(ask, field, hide);
      ask.addEventListener('click', () => field.focus({ preventScroll: true })); // the question takes the tap for its field
      box.addEventListener('submit', event => {
        event.preventDefault();
        const text = field.value;
        field.value = '';
        view.wantsInput = false;
        void sendInput(text);
      });
      field.addEventListener('keydown', event => {
        event.stopPropagation();
        if (event.key === 'Escape') { event.preventDefault(); command(cell.id); }
        else if (event.key === 'Enter' && !composing(event)) { event.preventDefault(); box.requestSubmit(); }
      });
      view.output.append(box);
      view.stdin = { box, ask, field };
    }
    view.output.hidden = false;
    // What the command asked (its last line) stands before the field.
    const last = view.lines.lastElementChild;
    view.lines.toggleAttribute('data-inline', Boolean(last));
    view.stdin.ask.replaceChildren(...(last ? [...last.cloneNode(true).childNodes] : []));
  }
  function maybeFocusInput(before) {
    if (!doc || !active || !doc.kernel.waiting_input || (before && before.waiting_input) || touchInput()) return;
    const id = doc.kernel.running;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const view = views.get(id);
      const focused = document.activeElement;
      if (destroyed || !view || !view.stdin || (focused && focused !== document.body && !root.contains(focused))) return;
      // Somebody typing somewhere else is not pulled away; an empty prompt row is nothing being typed.
      if (focused && /^(TEXTAREA|INPUT)$/.test(focused.tagName) && focused !== view.stdin.field && focused.value && focused !== view.input) return;
      view.stdin.field.focus({ preventScroll: true });
    }));
  }

  // The elapsed time of a running command ticks once a second (while the view is shown).
  function syncTicker() {
    const want = active && !destroyed && Boolean(doc && doc.cells.some(cell => cell.state === 'running'));
    if (want && !ticker) ticker = setInterval(() => { for (const cell of doc.cells) if (cell.state === 'running') markDirty(cell.id, Infinity); }, 1000);
    if (!want && ticker) { clearInterval(ticker); ticker = 0; }
  }

  // ── Changes of the cells ──
  function insertAt(index, type) {
    const id = newCellId();
    doc.cells = doc.cells.slice();
    doc.cells.splice(index, 0, normalCell({ id, type, source: '' }));
    queue.push({ op: 'insert', index, cell: { id, type, source: '' } });
    return id;
  }
  // A new cell before the cell `before` (null: at the end of the transcript, before the prompt row's cell). The cursor goes into it.
  function insertBefore(before, type) {
    if (!doc) return;
    const { draft } = split();
    // An empty draft is dropped when a text cell takes the end.
    if (!before && draft && !draft.source && type === 'markdown') {
      queue.push({ op: 'delete', id: draft.id });
      doc.cells = doc.cells.filter(cell => cell.id !== draft.id);
    }
    const target = before || (split().draft || {}).id;
    const at = doc.cells.findIndex(cell => cell.id === target);
    const id = insertAt(at < 0 ? doc.cells.length : at, type);
    renderAll();
    if (id === rowId) focusRow();
    else focusEditor(id);
  }
  const insertAfter = (id, type) => insertBefore(neighbour(id, 1), type);
  function deleteCell(id) {
    const ids = bodyIds();
    const at = ids.indexOf(id);
    const next = ids[at + 1] || ids[at - 1] || null;
    deletes.remove(id);
    if (next && views.has(next) && !touchInput()) command(next);
  }
  function setType(id, type) {
    const cell = findCell(id);
    if (!cell || cell.type === type) return;
    const at = doc.cells.indexOf(cell);
    doc.cells = doc.cells.slice();
    doc.cells[at] = normalCell({ id, type, source: cell.source });
    queue.push({ op: 'type', id, type });
    renderAll();
    if (views.has(id)) command(id); else focusRow();
  }
  // One place up or down among the cells of the transcript.
  function shift(id, step) {
    const other = neighbour(id, step);
    if (!other) return;
    const index = doc.cells.findIndex(cell => cell.id === other);
    const cells = doc.cells.slice();
    const [cell] = cells.splice(cells.findIndex(entry => entry.id === id), 1);
    cells.splice(index, 0, cell);
    doc.cells = cells;
    queue.push({ op: 'move', id, index });
    renderAll();
    command(id);
  }
  function editText(id) {
    const view = views.get(id);
    if (!view || view.type !== 'markdown') return;
    view.mdBox.hidden = true;
    view.editor.hidden = false;
    applyFold(view);
    view.input.focus({ preventScroll: true });
    const end = view.input.value.length;
    view.input.setSelectionRange(end, end);
  }

  // ── Running ──
  async function runCells(ids) {
    if (!doc) return false;
    const targets = ids.filter(id => { const cell = findCell(id); return cell && cell.type === 'code' && cell.source.trim() && !busyState(cell.state); });
    if (!targets.length) return false;
    if (everLive && !live) { notify(tr('Not connected. The command stays here.'), 'error'); return false; }
    // Shown as queued at once (the command moves up out of the prompt row); the engine's events say what really happens.
    const before = new Map();
    for (const id of targets) {
      before.set(id, findCell(id).state);
      take({ type: 'cell', id, patch: { state: 'queued' } });
    }
    const undo = () => { for (const [id, state] of before) { const cell = findCell(id); if (cell && cell.state === 'queued') take({ type: 'cell', id, patch: { state } }); } };
    try { await queue.flush(); } catch (error) { undo(); notify(tr(`Could not save the notebook: ${messageOf(error)}`), 'error'); return false; }
    if (destroyed) return false;
    try {
      const answer = await api.post(`${base}/run`, { ids: targets, client });
      if (answer && answer.kernel && !destroyed) take({ type: 'kernel', kernel: answer.kernel });
      return true;
    } catch (error) {
      undo();
      notify(tr(`Could not run the cell: ${messageOf(error)}`), 'error');
      return false;
    }
  }
  // Enter in the prompt row (and its run arrow): the command moves up and runs, and the view follows.
  function submit() {
    const { draft } = split();
    if (!draft || !draft.source.trim()) return;
    follow = true;
    void runCells([draft.id]).then(() => { if (follow) toEnd(); });
    toEnd();
  }
  function runInPlace(id) {
    const cell = findCell(id);
    if (!cell) return;
    follow = false;
    if (cell.type === 'code') void runCells([id]);
  }
  // Every command of the notebook but the one of the prompt row. The view stays where it is.
  function runMany(cells) {
    follow = false;
    void runCells(runnable(cells).map(cell => cell.id));
  }
  const runAll = () => runMany(split().body);
  async function post(path, body, failure) {
    try {
      const answer = await api.post(`${base}/${path}`, body || {});
      if (answer && answer.kernel && !destroyed) take({ type: 'kernel', kernel: answer.kernel });
      return answer;
    } catch (error) {
      notify(tr(`${failure}: ${messageOf(error)}`), 'error');
      return null;
    }
  }
  const interrupt = () => post('interrupt', {}, 'Could not stop the cell');
  const stopShell = () => post('stop', {}, 'Could not stop the shell');
  const clearOutputs = ids => { if (!ids) stoppedRun.clear(); else for (const id of ids) stoppedRun.delete(id); return post('clear', ids ? { ids } : {}, 'Could not clear the outputs'); };
  const sendInput = text => post('input', { text }, 'Could not send the input');

  // ── Menus ──
  async function copy(text) {
    try { await copyText(text); notify(tr('Copied'), 'success'); }
    catch { notify(tr('Could not copy'), 'error'); }
  }
  const menu = (anchor, items, label) => openMenu(anchor, items, { label: tr(label), sheet: touchInput(), animate: animate() });
  const item = (name, label, run, more = {}) => ({ name, label: tr(label), run, ...more });
  function cellMenu(id, anchor) {
    const cell = findCell(id);
    if (!cell) return;
    select(id);
    const { body } = split();
    const at = body.findIndex(entry => entry.id === id);
    const code = cell.type === 'code';
    const running = code && cell.state === 'running';
    const items = code ? [
      item('run', 'Run', () => runInPlace(id), { disabled: busyState(cell.state) }),
      item('run-from', 'Run from here', () => runMany(split().body.slice(at))),
      item('run-above', 'Run all above', () => runMany(split().body.slice(0, at)), { disabled: at === 0 }),
      ...(running ? [item('input', 'Send input', () => { const view = views.get(id); view.wantsInput = true; view.update(findCell(id), Infinity); if (view.stdin) view.stdin.field.focus({ preventScroll: true }); })] : []),
      null,
      item('clear', 'Clear output', () => void clearOutputs([id]), { disabled: !cell.lines.length && cell.state === 'idle' }),
      item('copy', 'Copy command', () => void copy(cell.source), { disabled: !cell.source }),
      item('copy-output', 'Copy output', () => void copy(outputText(cell.lines)), { disabled: !cell.lines.length }),
      null,
    ] : [
      item('edit', 'Edit', () => editText(id)),
      item('copy', 'Copy text', () => void copy(cell.source), { disabled: !cell.source }),
      null,
    ];
    items.push(
      item('up', 'Move up', () => shift(id, -1), { disabled: at <= 0 }),
      item('down', 'Move down', () => shift(id, 1), { disabled: at === body.length - 1 }),
      item('type', code ? 'Make text' : 'Make code', () => setType(id, code ? 'markdown' : 'code'), { disabled: busyState(cell.state) }),
    );
    if (touchInput()) items.push(null, item('add-code', 'Add code below', () => insertAfter(id, 'code')), item('add-text', 'Add text below', () => insertAfter(id, 'markdown')));
    items.push(null, item('delete', 'Delete', () => deleteCell(id), { danger: true }));
    menu(anchor, items, 'Cell menu');
  }
  function rowMenu() {
    menu(addButton, [
      item('text', 'Text cell', () => insertBefore(null, 'markdown')),
      item('paste', 'Paste', () => void paste()),
      item('run-all', 'Run all', runAll, { disabled: !runnable(split().body).length }),
      item('clear', 'Clear all outputs', () => void clearOutputs()),
    ], 'Add');
  }
  async function paste() {
    if (!canReadClipboard()) { notify(tr('This browser does not let the page read the clipboard'), 'error'); return; }
    let text = '';
    try { text = await navigator.clipboard.readText(); } catch { notify(tr('This browser does not let the page read the clipboard'), 'error'); return; }
    rowInput.focus({ preventScroll: true });
    rowInput.setRangeText(text, rowInput.selectionStart, rowInput.selectionEnd, 'end');
    rowInput.dispatchEvent(new Event('input'));
  }

  // ── The prompt row ──
  // The first character typed into an empty row makes its cell at the end of the notebook.
  rowInput.addEventListener('input', () => {
    if (!doc) return;
    const value = rowInput.value;
    if (!split().draft) {
      if (!value) return;
      rowId = insertAt(doc.cells.length, 'code');
      layoutDrawn = layoutKey();
    }
    setSource(rowId, value);
    highlight(rowHl, value);
    empty.hidden = bodyIds().length > 0 || Boolean(value);
    if (follow) toEnd();
  });
  rowInput.addEventListener('focus', () => { select(null); setCommandMode(false); });
  rowInput.addEventListener('keydown', event => {
    if (composing(event)) return;
    if (event.key === 'Enter') {
      if (mod(event) && event.shiftKey) { event.preventDefault(); runAll(); return; }
      if (mod(event)) { event.preventDefault(); submit(); return; }
      if (event.shiftKey || event.altKey || touchInput()) return; // a new line
      if (!rowInput.value.trim()) { event.preventDefault(); return; }
      if (isUnfinished(rowInput.value)) return;
      event.preventDefault();
      submit();
      return;
    }
    if (event.key === 'ArrowUp' && !event.shiftKey && onFirstLine(rowInput)) {
      const ids = bodyIds();
      if (!ids.length) return;
      event.preventDefault();
      const last = ids[ids.length - 1];
      follow = false;
      if (views.get(last).type === 'markdown') command(last); else focusEditor(last);
      return;
    }
    if (event.key === 'Escape') {
      const ids = bodyIds();
      if (!ids.length) return;
      event.preventDefault();
      event.stopPropagation();
      command(ids[ids.length - 1]);
      return;
    }
    if (event.key === 'Tab') typeTab(event, rowInput);
  });
  sendButton.addEventListener('click', () => { submit(); if (!touchInput()) rowInput.focus({ preventScroll: true }); });
  addButton.addEventListener('click', rowMenu);
  // The buttons of the row do not take the editor's focus away (a phone's keyboard stays).
  for (const node of [addButton, sendButton]) node.addEventListener('mousedown', event => event.preventDefault());
  promptRow.addEventListener('click', event => { if (event.target === promptRow || event.target === mark) rowInput.focus({ preventScroll: true }); });

  // ── Keys ──
  const onFirstLine = input => input.value.lastIndexOf('\n', input.selectionStart - 1) < 0 || input.selectionStart === 0;
  const onLastLine = input => input.value.indexOf('\n', input.selectionEnd) < 0;
  function typeTab(event, input) {
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    if (!document.execCommand || !document.execCommand('insertText', false, '  ')) {
      input.setRangeText('  ', input.selectionStart, input.selectionEnd, 'end');
      input.dispatchEvent(new Event('input'));
    }
  }
  // Edit mode (the focus in a cell's editor).
  function editKey(event, id, view) {
    if (composing(event)) return;
    event.stopPropagation();
    if (view.type === 'markdown') {
      if (event.key === 'Escape' || (event.key === 'Enter' && (event.shiftKey || mod(event)))) { event.preventDefault(); command(id); }
      return;
    }
    if (event.key === 'Enter') {
      if (mod(event) && event.shiftKey) { event.preventDefault(); runAll(); return; }
      if (mod(event)) { event.preventDefault(); runInPlace(id); return; }
      if (event.shiftKey || event.altKey || touchInput() || isUnfinished(view.input.value)) return; // a new line
      event.preventDefault();
      runInPlace(id);
      move(id, 1);
      return;
    }
    if (event.key === 'Escape') { event.preventDefault(); command(id); }
    else if (event.key === 'Tab') typeTab(event, view.input);
    else if (event.key === 'ArrowUp' && !event.shiftKey && onFirstLine(view.input) && neighbour(id, -1)) { event.preventDefault(); move(id, -1); }
    else if (event.key === 'ArrowDown' && !event.shiftKey && onLastLine(view.input)) { event.preventDefault(); move(id, 1); }
  }
  // Command mode (the focus on a cell itself).
  function commandKey(event, id) {
    const view = views.get(id);
    if (!view || event.target !== view.cell || composing(event) || event.altKey) return;
    const plain = !event.ctrlKey && !event.metaKey;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const done = () => event.preventDefault();
    if (key === 'Enter' && mod(event) && event.shiftKey) { done(); runAll(); return; }
    if (key === 'Enter' && mod(event)) { done(); runInPlace(id); return; }
    if (key === 'Enter' && event.shiftKey && plain) { done(); runInPlace(id); move(id, 1); return; }
    if (!plain || event.shiftKey) return;
    if (key === 'Enter') { done(); focusEditor(id); return; }
    if (key === 'ArrowDown' || key === 'j') { done(); const next = neighbour(id, 1); if (next) command(next); else focusRow(); return; }
    if (key === 'ArrowUp' || key === 'k') { done(); const prev = neighbour(id, -1); if (prev) command(prev); return; }
    if (key === 'a') { done(); insertBefore(id, 'code'); return; }
    if (key === 'b') { done(); insertAfter(id, 'code'); return; }
    if (key === 'm') { done(); setType(id, 'markdown'); return; }
    if (key === 'y') { done(); setType(id, 'code'); return; }
    if (key === 'z') { done(); toggleFold(id); return; }
    if (key === 'd') {
      done();
      const now = Date.now();
      if (now - ddAt < DD_MS) { ddAt = 0; deleteCell(id); } else ddAt = now;
    }
  }

  // ── The restart confirmation (MD2 dialog: title, body, Cancel then Restart in the error colour: the shell's state is lost) ──
  let dialog = null;
  function closeDialog() {
    if (!dialog) return;
    const { layer, opener, release } = dialog;
    dialog = null;
    release();
    layer.remove();
    if (opener && opener.isConnected) opener.focus({ preventScroll: true });
  }
  function confirmRestart() {
    if (!doc || dialog) return;
    const running = doc.kernel.running ? codeNumber(doc.cells, doc.kernel.running) : 0;
    const layer = el('div', 'nb-dialog-layer');
    const box = el('div', 'nb-dialog', { role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'nb-restart-title', 'aria-describedby': 'nb-restart-text', id: 'nb-restart' });
    box.append(el('h2', 'nb-dialog-title', { id: 'nb-restart-title', text: tr('Restart the shell?') }));
    box.append(el('p', 'nb-dialog-text', {
      id: 'nb-restart-text',
      text: tr(running
        ? `Variables, the working directory and the running cell ${running} are lost. The outputs stay in the notebook.`
        : 'Variables and the working directory are lost. The outputs stay in the notebook.'),
    }));
    const actions = el('div', 'nb-dialog-actions');
    const cancel = textButton('nb-text-btn', 'Cancel');
    const confirm = textButton('nb-text-btn nb-danger', 'Restart');
    actions.append(cancel, confirm);
    box.append(actions);
    layer.append(box);
    layer.addEventListener('pointerdown', event => { if (event.target === layer) closeDialog(); });
    layer.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeDialog(); }
      if (event.key === 'Tab') { // the focus stays in the dialog
        if (event.shiftKey && document.activeElement === cancel) { event.preventDefault(); confirm.focus(); }
        else if (!event.shiftKey && document.activeElement === confirm) { event.preventDefault(); cancel.focus(); }
      }
    });
    cancel.addEventListener('click', closeDialog);
    confirm.addEventListener('click', () => { closeDialog(); void post('restart', {}, 'Could not restart the shell'); });
    dialog = { layer, opener: document.activeElement, release: backSurface(closeDialog) };
    document.body.append(layer);
    confirm.focus();
  }

  // The actions of the page header (its buttons and its menu).
  function action(name) {
    if (name === 'rename' && typeof options.onRename === 'function') options.onRename();
    else if (name === 'download') { if (doc) saveFile(fileName(doc.path), ipynbOf({ ...doc, cells: shown() }), 'application/x-ipynb+json'); }
    else if (name === 'clear') void clearOutputs();
    else if (name === 'stop-shell') void stopShell();
    else if (name === 'restart') confirmRestart();
    else if (name === 'run-all') runAll();
    else if (name === 'interrupt') void interrupt();
  }

  // A page that is hidden or closed may not get another turn: what waits for Undo is sent then ("leaving never cancels a deletion").
  const leaving = () => { if (document.visibilityState === 'hidden') deletes.commit(); };
  const unload = () => deletes.commit();
  document.addEventListener('visibilitychange', leaving);
  window.addEventListener('pagehide', unload);

  reportStatus();
  void reload();
  void stream();

  return {
    flush() { deletes.commit(); return queue.flush().catch(() => {}); },
    setActive(on) { active = Boolean(on); syncTicker(); },
    setTerminal,
    action,
    destroy() {
      deletes.commit();
      destroyed = true;
      closeDialog();
      closeMenu();
      document.removeEventListener('visibilitychange', leaving);
      window.removeEventListener('pagehide', unload);
      if (streamCtrl) streamCtrl.abort();
      if (frame) cancelAnimationFrame(frame);
      if (foldFrame) cancelAnimationFrame(foldFrame);
      foldSizes.disconnect();
      endSizes.disconnect();
      if (ticker) clearInterval(ticker);
      void queue.flush().catch(() => {}).finally(() => queue.dispose()); // what was typed is still sent
      host.textContent = '';
    },
  };
}
