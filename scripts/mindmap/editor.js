// One open map: the mind-elixir instance, the keyboard shortcuts and the actions shared by the keys and the bottom bar.
import MindElixir from 'mind-elixir';
import { actionFor } from './keys.mjs';
import { pickDirectional } from './nav.mjs';
import { attachTouch } from './touch.js';
import { LINK_FIELDS, RIGHT_ONLY, escapeHtml, plainDoc, safeLink, sanitizeDoc, withoutDoneRole, withoutTaskLinks } from './doc.mjs';
import { doneMenu, findDoneGroup, moveTopic, pathTo as topicsTo, selectionAfter } from './done-group.mjs';
import { accessibleName as sessionLabel, boundTopic, markOf as sessionMarkOf, tooltipText as sessionTooltip } from './session-send.mjs';
import { accessibleName, badgeOf, tooltipText } from './task-badge.mjs';
import { PATHS } from '../h5-shell/Icons.jsx';
import { CLIPBOARD_TYPE, clipboardPayload, topicsFromClipboard } from './clipboard.mjs';
import { parseTransform, transformOf } from './view-memory.mjs';
import { IMAGE, ImageError, compressImage, imageChars, pictureSizes } from './image.mjs';
import { attachPictureTools, naturalSize } from './picture-tools.js';
import { linkOf, singleWebLink } from './links.mjs';
import { markdownLink, topicHtml } from './markdown.mjs';
import { subtreeDoc, topicLabel, topicPath } from './topic-menu.mjs';
import { noteExcerpt } from './note.mjs';

const keep = value => (typeof I18n !== 'undefined' && I18n.keep ? I18n.keep(value) : value);

const APPLE = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '');
const TEXT_FIELD = 'input, textarea, select, [contenteditable]';
const parseHtml = text => new DOMParser().parseFromString(text, 'text/html'); // an inert document: no script runs and nothing is loaded

// Dark colours of the app (Material UI dark palette, as in h5.css).
const THEME = {
  name: 'tagent-dark',
  type: 'dark',
  palette: ['#64b5f6', '#81c784', '#ffb74d', '#ba68c8', '#4db6ac', '#e57373', '#f06292', '#aed581'],
  cssVar: {
    '--node-gap-x': '30px', '--node-gap-y': '10px', '--main-gap-x': '65px', '--main-gap-y': '26px',
    '--root-radius': '14px', '--main-radius': '10px', '--topic-padding': '4px 8px',
    '--root-color': '#fff', '--root-bgcolor': '#1976d2', '--root-border-color': 'transparent',
    '--main-color': '#fff', '--main-bgcolor': '#2c2c2c', '--main-bgcolor-transparent': 'rgba(44, 44, 44, .8)',
    '--color': 'rgba(255, 255, 255, .87)', '--bgcolor': '#121212', '--selected': '#90caf9', '--accent-color': '#90caf9',
    '--panel-color': '#fff', '--panel-bgcolor': '#1e1e1e', '--panel-border-color': 'rgba(255, 255, 255, .12)',
    '--map-padding': matchMedia('(pointer: coarse)').matches ? '20px 16px' : '50px 80px', // on a phone the padding would only shrink the fitted map
  },
};

// The colours of the mark of a topic linked to a task ("Topics linked to tasks" in docs/design/mind-maps.md), following what the page uses elsewhere:
// `working` the primary blue of the dark theme; `notice` blue 800, the page's colour for "waits for you" (theme.notice, needs you and review; filled, with
// white text); `done` green 300; `failed` the error red; `missing` amber 300 as the map's other warnings; `grey` secondary text. All but `notice` are
// drawn on the mark's own near-black pill, so they read on every topic colour.
export const TASK_COLORS = { working: '#90caf9', notice: '#1565c0', done: '#81c784', failed: '#f44336', missing: '#ffb74d', grey: 'rgba(255, 255, 255, .7)' };

// The topics of a tree that are linked to `ref`.
const linksTo = (node, ref) => (node.task && node.task.instance === ref.instance && node.task.id === ref.id ? 1 : 0) + (node.children || []).reduce((sum, child) => sum + linksTo(child, ref), 0);

// Gives the topics of `to` the fields that `from` has (task links, session bindings, sent marks, the Done group's role), by topic id. Returns whether one changed.
function copyLinks(from, to) {
  const links = new Map();
  (function read(node) { links.set(node.id, node); (node.children || []).forEach(read); })(from);
  let changed = false;
  (function write(node) {
    const source = links.get(node.id);
    for (const field of [...Object.keys(LINK_FIELDS), 'role']) {
      const value = source && source[field];
      if (JSON.stringify(value) === JSON.stringify(node[field])) continue;
      changed = true;
      if (value) node[field] = typeof value === 'object' ? { ...value } : value; else delete node[field];
    }
    (node.children || []).forEach(write);
  })(to);
  return changed;
}

// Whether exactly the topics that the data shows (not those under a folded topic) are drawn.
function drawnAsData(mind) {
  const shown = new Set();
  (function walk(node) { shown.add(node.id); if (node.expanded !== false) (node.children || []).forEach(walk); })(mind.nodeData);
  const drawn = [...mind.nodes.querySelectorAll('.me-tpc')];
  return drawn.length === shown.size && drawn.every(tpc => tpc.nodeObj && shown.has(tpc.nodeObj.id));
}

// The ids of a branch, and every topic of one.
const branchIds = (node, ids = []) => { ids.push(node.id); (node.children || []).forEach(child => branchIds(child, ids)); return ids; };

// The time of a sent mark as the page writes times.
export const sentWhen = at => new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export async function createEditor(host, doc, handlers) {
  const tasks = handlers.tasks || null; // `options.tasks` of the page; without it nothing of the task links shows
  const sessions = handlers.sessions || null; // `options.sessions` of the page; without it nothing of the session bindings shows
  for (const [tone, color] of Object.entries(TASK_COLORS)) host.style.setProperty(`--mm-task-${tone}`, color);
  const mind = new MindElixir({
    el: host, direction: RIGHT_ONLY, toolBar: false, contextMenu: false, keypress: true, allowUndo: true, theme: THEME, alignment: 'nodes',
    newTopicName: handlers.t('New topic'), scaleMin: 0.2, scaleMax: 3,
    // A drag with the left button on empty canvas selects the topics it covers (the user's choice, 2026-11-20); the map moves with a scroll or two
    // fingers on a trackpad, Space and a drag, or a drag with the right button (the library pans with the other button). "Mouse" in docs/design/mind-maps.md.
    mouseSelectionButton: 0,
    // Every text the library would draw as HTML goes through this. A topic's text shows its inline markdown (bold, italic, strikethrough, code, links) as formatted text
    // ("Inline markdown in topic text" in docs/design/mind-maps.md); the stored text stays as typed and the editor opens on it. The labels of arrows and summaries are escaped only.
    markdown: (text, item) => (item && typeof item.topic === 'string' ? topicHtml(text) : escapeHtml(text)),
  });
  await mind.init({ nodeData: doc.nodeData, arrows: doc.arrows, summaries: doc.summaries, direction: RIGHT_ONLY, theme: THEME });
  if (!mind.container) throw new Error('The editor could not start');
  // The selection rectangle in the theme's primary colour (the library draws it in its own blue).
  const area = mind.selection && mind.selection.getSelectionArea && mind.selection.getSelectionArea();
  if (area) Object.assign(area.style, { background: 'rgba(144, 202, 249, 0.16)', border: '1px solid #90caf9', borderRadius: '4px' });
  // Undo and redo redraw only the fields the library knows (`diffRefresh`), so the task links of the restored map are put back beside it.
  const diffRefresh = mind.diffRefresh;
  if (diffRefresh) mind.diffRefresh = function diffRefreshWithTasks(data) {
    const result = diffRefresh.call(this, data);
    const changedFields = copyLinks(data.nodeData, this.nodeData);
    // The library leaves a topic moved into or out of a folded one where it was drawn (or draws none): the topics are then drawn anew from the data.
    // `refresh()` without a document changes no data and fires no event of the history.
    if (!drawnAsData(this)) this.refresh();
    else if (changedFields) this.linkDiv();
    return result;
  };
  mind.container.onkeydown = null; // the shortcuts are handled below; the library's own handler also blocks keys such as reload
  // The library's scaleFit leaves the map off-centre when it scales down (its transform origin is the canvas, not the nodes), so the centre is put right from what is on the screen.
  function fitMap() {
    mind.scaleFit();
    const c = mind.container.getBoundingClientRect();
    const n = mind.nodes.getBoundingClientRect();
    mind.move((c.left + c.right) / 2 - (n.left + n.right) / 2, (c.top + c.bottom) / 2 - (n.top + n.bottom) / 2);
  }
  // A small mark on topics with a note and its first lines, as plain text, in the tooltip (the note itself, Markdown, is opened with the Note action), and
  // the status mark of a topic linked to a task, at the end of its text. Returns whether a topic changed its size, so the lines have to be drawn again.
  function markTopics(list = mind.nodes.querySelectorAll('.me-tpc')) {
    let resized = false;
    for (const el of list) {
      const node = el.nodeObj;
      if (!node) continue;
      const hadDone = el.querySelector(':scope > .mm-done');
      if (node.role === 'done') {
        if (!hadDone) {
          el.insertBefore(doneBadge(handlers.t('Done group')), el.querySelector(':scope > .mm-task, :scope > .mm-session, :scope > .mm-sent, :scope > .tags'));
          resized = true;
        }
      } else if (hadDone) { hadDone.remove(); resized = true; }
      const linked = Boolean(tasks && node.task);
      const had = el.querySelector(':scope > .mm-task');
      let title = '';
      if (linked) {
        const available = Boolean(tasks.available);
        let resolved = null;
        if (available) { try { resolved = tasks.resolve(node.task); } catch { resolved = null; } }
        const badge = badgeOf(resolved, available);
        const word = badge.word ? handlers.t(badge.word) : '';
        const name = accessibleName(resolved, handlers.t, available);
        const tip = tooltipText(resolved, handlers.t, available);
        const signature = JSON.stringify([badge.key, word, name, available]);
        if (!had || had.dataset.signature !== signature) {
          const width = el.offsetWidth;
          const mark = taskMark(badge, word, name, available);
          mark.dataset.signature = signature;
          if (had) had.replaceWith(mark);
          else el.insertBefore(mark, el.querySelector(':scope > .mm-session, :scope > .mm-sent, :scope > .tags'));
          if (el.offsetWidth !== width) resized = true;
        }
        el.dataset.task = badge.key;
        title = tip;
      } else {
        if (had) { had.remove(); resized = true; }
        delete el.dataset.task;
      }
      const bound = Boolean(sessions && node.session);
      const hadSession = el.querySelector(':scope > .mm-session');
      if (bound) {
        const available = Boolean(sessions.available);
        let resolved = null;
        if (available) { try { resolved = sessions.resolve(node.session); } catch { resolved = null; } }
        const look = sessionMarkOf(resolved, available);
        const word = look.word ? handlers.t(look.word) : '';
        const name = sessionLabel(resolved, handlers.t, available);
        const chat = Boolean(resolved && resolved.item && resolved.item.view === 'chat');
        const signature = JSON.stringify([look.key, word, name, available, chat]);
        if (!hadSession || hadSession.dataset.signature !== signature) {
          const width = el.offsetWidth;
          const mark = sessionBadge(look, word, name, available, chat);
          mark.dataset.signature = signature;
          if (hadSession) hadSession.replaceWith(mark);
          else el.insertBefore(mark, el.querySelector(':scope > .mm-sent, :scope > .tags'));
          if (el.offsetWidth !== width) resized = true;
        }
        el.dataset.session = look.key;
        title = [title, sessionTooltip(resolved, handlers.t, available)].filter(Boolean).join('\n');
      } else {
        if (hadSession) { hadSession.remove(); resized = true; }
        delete el.dataset.session;
      }
      const hadSent = el.querySelector(':scope > .mm-sent');
      if (sessions && node.sent) {
        const name = `${handlers.t('Sent to the session')}, ${sentWhen(node.sent.at)}`;
        if (!hadSent || hadSent.getAttribute('aria-label') !== name) {
          const mark = sentBadge(name);
          if (hadSent) hadSent.replaceWith(mark);
          else { el.insertBefore(mark, el.querySelector(':scope > .tags')); resized = true; }
        }
        title = [title, name].filter(Boolean).join('\n');
      } else if (hadSent) { hadSent.remove(); resized = true; }
      if (node.note) { el.dataset.note = '1'; title = title ? `${title}\n\n${noteExcerpt(node.note)}` : noteExcerpt(node.note); }
      else delete el.dataset.note;
      if (title) { if (el.title !== title) el.title = title; el.dataset.titled = '1'; }
      else if (el.dataset.titled) { el.removeAttribute('title'); delete el.dataset.titled; }
    }
    return resized;
  }
  function svgOf(path, box = '0 0 1024 1024') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', box);
    svg.setAttribute('fill', 'currentColor');
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    line.setAttribute('d', path);
    svg.append(line);
    return svg;
  }
  // The mark of a bound topic: the task list's glyph of a session (the chat bubble for a conversation, else Claude's star), a ring or a warning, and a word
  // only for the states that need the eye.
  function sessionBadge(look, word, name, available, chat) {
    const mark = document.createElement('span');
    mark.className = 'mm-session';
    mark.dataset.tone = look.tone;
    mark.dataset.mark = look.mark;
    mark.setAttribute('aria-label', name);
    if (available) { mark.setAttribute('role', 'button'); mark.setAttribute('aria-haspopup', 'menu'); mark.tabIndex = -1; }
    else mark.setAttribute('role', 'img');
    const shape = document.createElement('span');
    shape.className = look.mark === 'ring' ? 'mm-task-ring' : look.mark === 'warning' ? 'mm-task-warning' : 'mm-session-glyph';
    shape.setAttribute('aria-hidden', 'true');
    if (look.mark === 'warning') shape.append(svgOf(PATHS.warning));
    else if (look.mark === 'glyph') { if (chat) shape.append(svgOf(PATHS.chatSession)); else shape.textContent = '\u2733\uFE0E'; }
    mark.append(shape);
    if (word) { const text = document.createElement('span'); text.className = 'mm-task-word'; text.textContent = word; mark.append(text); }
    return mark;
  }
  // The mark of the Done group: a check in a ring.
  function doneBadge(name) {
    const mark = document.createElement('span');
    mark.className = 'mm-done';
    mark.setAttribute('role', 'img');
    mark.setAttribute('aria-label', name);
    mark.title = name;
    mark.append(svgOf(PATHS.check));
    return mark;
  }
  function sentBadge(name) {
    const mark = document.createElement('span');
    mark.className = 'mm-sent';
    mark.setAttribute('role', 'img');
    mark.setAttribute('aria-label', name);
    mark.title = name;
    mark.append(svgOf(PATHS.check));
    return mark;
  }
  function taskMark(badge, word, name, available) {
    const mark = document.createElement('span');
    mark.className = 'mm-task';
    mark.dataset.tone = badge.tone;
    mark.dataset.mark = badge.mark;
    mark.setAttribute('aria-label', name);
    if (available) { mark.setAttribute('role', 'button'); mark.setAttribute('aria-haspopup', 'menu'); mark.tabIndex = -1; }
    else mark.setAttribute('role', 'img');
    const shape = document.createElement('span');
    shape.className = `mm-task-${badge.mark}`;
    shape.setAttribute('aria-hidden', 'true');
    if (badge.mark === 'check' || badge.mark === 'warning') {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 1024 1024');
      svg.setAttribute('fill', 'currentColor');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', PATHS[badge.mark]);
      svg.append(path);
      shape.append(svg);
    }
    mark.append(shape);
    if (word) { const text = document.createElement('span'); text.className = 'mm-task-word'; text.textContent = word; mark.append(text); }
    return mark;
  }
  markTopics();
  mind.linkDiv();
  fitMap();
  // A map opened before on this device comes back at its zoom and position ("Mind maps come back as you left them" in docs/design/mind-maps.md); the first
  // time it was fitted just above. The library keeps both in the transform of its map element.
  const getView = () => parseTransform(mind.map.style.transform);
  const setView = view => {
    if (!view) return;
    mind.map.style.transform = transformOf(view);
    mind.scaleVal = view.s;
    mind.bus.fire('scale', view.s);
  };
  if (handlers.view) setView(handlers.view);
  // The root is at the left end of the map, so centring a map wider than the canvas would push it off the screen: such a map starts at the left edge instead.
  function actualSize() {
    mind.scale(1);
    mind.toCenter();
    const c = mind.container.getBoundingClientRect();
    const n = mind.nodes.getBoundingClientRect();
    if (n.width > c.width) mind.move(c.left - n.left, 0);
  }

  let disposed = false;
  let pictureTools = null;
  const changed = () => { if (!disposed) handlers.onChange(); };
  const selection = () => mind.currentNodes || [];
  const current = () => selection().at(-1) || null;
  const editBox = () => mind.nodes.querySelector('#input-box');
  const isEditing = () => Boolean(editBox());
  const select = tpc => { if (tpc) mind.selectNode(tpc); };
  const root = () => mind.findEle(mind.nodeData.id);
  function ensure() { if (!current()) select(root()); return current(); }
  const finishEdit = () => { const box = editBox(); if (box) box.blur(); };
  // The edit box of a topic and that topic's id (the library uses the same box id for the label of an arrow or a summary).
  let topicBox = null;
  let topicBoxId = null;

  // A topic opened for editing is the only place the on-screen keyboard is asked for; this call is synchronous, inside the tap or click that asked for it.
  function editTopic(tpc, { typed = false } = {}) {
    if (!tpc) return;
    finishEdit();
    if (!selection().includes(tpc)) select(tpc);
    mind.editTopic(tpc);
    const box = editBox();
    if (!box) return;
    box.setAttribute('translate', 'no');
    box.focus();
    if (typed) box.textContent = '';
  }

  const actions = {
    addChild() { finishEdit(); ensure(); mind.addChild(); },
    addSibling() { finishEdit(); ensure(); mind.insertSibling('after'); },
    addBefore() { finishEdit(); ensure(); mind.insertSibling('before'); },
    addParent() { finishEdit(); const tpc = ensure(); if (tpc.nodeObj.parent) mind.insertParent(); },
    edit() { editTopic(ensure()); },
    remove() {
      finishEdit();
      const list = selection().filter(tpc => tpc.nodeObj.parent);
      if (list.length) mind.removeNodes(list);
    },
    toggleFold() {
      const tpc = ensure();
      if (tpc.nodeObj.parent && tpc.nodeObj.children && tpc.nodeObj.children.length) mind.expandNode(tpc); // the central topic has no fold
    },
    undo() { finishEdit(); mind.undo(); changed(); mind.container.focus({ preventScroll: true }); },
    redo() { finishEdit(); mind.redo(); changed(); mind.container.focus({ preventScroll: true }); },
    fit() { fitMap(); },
    zoomIn() { mind.scale(mind.scaleVal * 1.2); },
    zoomOut() { mind.scale(mind.scaleVal / 1.2); },
    zoomReset() { actualSize(); },
    goRoot() { select(root()); },
    goParent() { const tpc = current(); if (tpc && tpc.nodeObj.parent) select(mind.findEle(tpc.nodeObj.parent.id)); },
    selectAll() { mind.selectNodes([...mind.nodes.querySelectorAll('.me-tpc')]); },
    selectSiblings() { const tpc = current(); if (tpc && tpc.nodeObj.parent) mind.selectNodes(tpc.nodeObj.parent.children.map(node => mind.findEle(node.id))); },
    selectChildren() {
      const tpc = current();
      const children = tpc && tpc.nodeObj.expanded !== false ? tpc.nodeObj.children || [] : [];
      if (children.length) { mind.clearSelection(); mind.selectNodes(children.map(node => mind.findEle(node.id))); }
    },
    moveUp() { mind.moveUpNode(); },
    moveDown() { mind.moveDownNode(); },
    summary() { if (selection().length) mind.createSummary(); },
    relationship() { const [a, b] = selection().slice(-2); if (a && b && a !== b) mind.createArrow(a, b); },
    up() { move('up'); }, down() { move('down'); }, left() { move('left'); }, right() { move('right'); },
    type() { editTopic(ensure(), { typed: true }); },
    saveNow() { handlers.onSaveNow(); },
    note() { handlers.onOpenInfo('note'); },
    label() { handlers.onOpenInfo('label'); },
    link() { handlers.onOpenInfo('link'); },
    back() { handlers.onBack(); },
    // The More menu (no clipboard event): the topics are kept here for Paste topic, and the other forms go to the system clipboard where the
    // browser allows it, so they can be pasted into another app.
    copyTopics() {
      const list = selection();
      if (!list.length) return;
      buffer = copiedNodes();
      cut = null;
      void writeSystemClipboard(buffer);
    },
    cutTopics() { actions.copyTopics(); rememberCut(); actions.remove(); },
    pasteTopics() { void pasteFromMenu(); },
  };
  let buffer = null;
  // The topics of the last cut in this editor. Pasting exactly those once is a move, which keeps their task links; every other paste is a copy.
  let cut = null;
  const rememberCut = () => { cut = JSON.stringify(buffer); };
  const copiedNodes = () => selection().map(tpc => JSON.parse(mind.stringifyData(tpc.nodeObj)));

  async function writeSystemClipboard(nodes) {
    const payload = clipboardPayload(nodes);
    const clip = navigator.clipboard;
    try {
      if (clip && clip.write && typeof ClipboardItem !== 'undefined') {
        await clip.write([new ClipboardItem({ 'text/plain': new Blob([payload['text/plain']], { type: 'text/plain' }), 'text/html': new Blob([payload['text/html']], { type: 'text/html' }) })]);
      } else if (clip && clip.writeText) await clip.writeText(payload['text/plain']);
    } catch { /* not allowed here: Paste topic still has the copy */ }
  }
  // Paste topic of the More menu: what the system clipboard holds when the browser lets the page read it, the exact copy when that is what is there
  // (or when the clipboard cannot be read).
  async function pasteFromMenu() {
    const read = await readSystemClipboard();
    if (read && buffer && read.text.trim() === clipboardPayload(buffer)['text/plain'].trim()) { pasteNodes(buffer); return; }
    if (read && handlers.askLinkName && singleWebLink(read)) { pasteLinkAsTopic(read); return; }
    if (read && pasteFound(read)) return;
    if (buffer && buffer.length) pasteNodes(buffer);
  }

  // The Done group ("The Done group" in docs/design/mind-maps.md). Setting it (or taking the role off) is one undo step.
  async function toggleDoneGroup(topicId) {
    if (disposed) return;
    finishEdit();
    const tpc = showTopic(topicId);
    if (!tpc || !tpc.nodeObj.parent) return;
    const set = tpc.nodeObj.role !== 'done';
    (function clear(node) { if (node.role && node.id !== topicId) delete node.role; (node.children || []).forEach(clear); })(mind.nodeData);
    await mind.reshapeNode(tpc, { role: set ? 'done' : undefined });
  }
  // Moves a topic without the library's own move: that one opens a folded destination and scrolls to it. The new tree goes through `diffRefresh`
  // (what undo uses, so a folded Done group is never drawn open), and the history gets it as one "moveNodesIn" step: the library's `refresh`
  // event, fired before the tree changes, leaves its last snapshot at the state before the move.
  function applyMove(data, id, parentId, selectId) {
    mind.diffRefresh(data);
    mind.clearSelection();
    const next = selectId ? mind.findEle(selectId) : null;
    if (next) select(next);
    const found = target => topicsTo(mind.nodeData, target).at(-1);
    mind.bus.fire('operation', { name: 'moveNodesIn', target: [found(id)], destination: found(parentId) });
  }
  // "Mark as done": the topic becomes the last child of the Done group. Returns { name, undo } for the notice, or null when nothing moved.
  function markDone(topicId) {
    if (disposed) return null;
    finishEdit();
    const data = mind.getData();
    if (doneMenu(data.nodeData, topicId).mark !== 'move') return null;
    const group = findDoneGroup(data.nodeData);
    const parent = topicsTo(data.nodeData, topicId).at(-2);
    const parentId = parent.id;
    const index = parent.children.findIndex(child => child.id === topicId);
    const next = selectionAfter(data.nodeData, topicId);
    moveTopic(data.nodeData, topicId, group.id);
    applyMove(data, topicId, group.id, next);
    const step = mind.historyStack.getEntries()[mind.historyStack.currentIndex - 1];
    // The notice's Undo: the history step while it is still the last one (Redo works then), else the topic is moved back as a new change.
    function undo() {
      if (disposed) return;
      finishEdit();
      if (mind.historyStack.getEntries()[mind.historyStack.currentIndex - 1] === step) { actions.undo(); return; }
      const now = mind.getData();
      const path = topicsTo(now.nodeData, topicId);
      if (!path || path.at(-2)?.id !== group.id) return; // already undone, moved elsewhere or deleted
      if (!moveTopic(now.nodeData, topicId, parentId, index)) { handlers.notify(handlers.t('Could not undo')); return; }
      applyMove(now, topicId, parentId, topicId);
    }
    return { name: topicLabel(group.topic).slice(0, 40), undo };
  }

  function move(dir) {
    const tpc = current();
    if (!tpc) { select(root()); return; }
    const node = tpc.nodeObj;
    // The tree grows to the right: Left is the parent and Right one of the children, even when a topic of another branch is nearer on the screen.
    if (dir === 'left') { if (node.parent) select(mind.findEle(node.parent.id)); return; }
    const children = dir === 'right' ? new Set((node.expanded === false ? [] : node.children || []).map(child => child.id)) : null;
    const rects = [...mind.nodes.querySelectorAll('.me-tpc')].filter(el => !children || el === tpc || children.has(el.nodeObj.id)).map(el => {
      const r = el.getBoundingClientRect();
      return { id: el.nodeObj.id, el, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    });
    const id = pickDirectional(rects, node.id, dir);
    if (id) select(mind.findEle(id));
  }

  // A pasted copy carries no task link ("Copies carry no link"). A move does: the cut topics, when their tasks are not linked in the map any more (an
  // undone cut left them there).
  function pasteNodes(nodes) {
    const target = ensure();
    const linked = node => (node.task ? linksTo(mind.nodeData, node.task) > 0 : false) || (node.children || []).some(linked);
    const there = new Set(branchIds(mind.nodeData)); // an undone cut left the topics where they were: then this paste is a copy
    const move = cut !== null && JSON.stringify(nodes) === cut && !nodes.some(linked) && !nodes.some(node => branchIds(node).some(id => there.has(id)));
    cut = null;
    // A pasted Done group is an ordinary topic; a cut one that is moved keeps the role, unless the map got another group meanwhile. `sanitizeDoc`
    // drops the role of the root it is given, so each topic is cleaned under a holder.
    const keepRole = move && !findDoneGroup(mind.nodeData);
    const clean = nodes.map(node => sanitizeDoc({ nodeData: { topic: '', children: [move ? node : withoutTaskLinks(node)] } }).nodeData.children[0])
      .map(node => (keepRole ? node : withoutDoneRole(node)));
    mind.copyNodes(clean.map(nodeObj => ({ nodeObj })), target);
    return target;
  }
  // `forms`: { custom, html, text } read from the clipboard; `named`: the text of the one new topic instead (a pasted link that got a name). Returns whether
  // something was pasted (or refused with a message).
  function pasteFound(forms, named = '') {
    let found;
    try { found = named ? { nodes: [{ topic: named, children: [] }], exact: false, topics: 1 } : topicsFromClipboard(forms, { parseHtml }); } catch (error) { handlers.notify(handlers.t(error.message || 'These topics cannot be pasted')); return true; }
    if (!found) return false;
    let target;
    try { target = pasteNodes(found.nodes); } catch { handlers.notify(handlers.t('These topics cannot be pasted')); return true; }
    // Topics from another app become a branch: say where it went (a copy inside T-Agent pastes as it was, without a message).
    if (!found.exact && handlers.info) {
      const name = String(target && target.nodeObj ? target.nodeObj.topic : '').slice(0, 40);
      handlers.info(handlers.t(found.topics === 1 ? `Pasted 1 topic under \u201c${keep(name)}\u201d` : `Pasted ${found.topics} topics under \u201c${keep(name)}\u201d`));
    }
    return true;
  }

  // One web link pasted on a selected topic: its name is asked first ("Naming a pasted link" in docs/design/mind-maps.md). `name` is null when the person
  // wants the address alone, which then pastes as any text does.
  function pasteLinkAsTopic(forms) {
    const url = singleWebLink(forms);
    const tpc = ensure();
    if (!tpc) return;
    const id = tpc.nodeObj.id;
    handlers.askLinkName(url, {}, name => {
      if (disposed) return;
      const target = pathTo(id) && showTopic(id);
      if (target && current() !== target) { mind.clearSelection(); select(target); }
      const link = name === null ? url : markdownLink(name, url);
      pasteFound(forms, link === url ? '' : link);
    });
  }
  // The same while the topic's text is being edited. The dialog takes the focus, which would end the edit: the box gets the topic's stored text back first, so
  // that ending it records nothing, and the whole new text is then one change (one undo step). After it the topic is in editing again, the caret after the link.
  function pasteLinkIntoBox(box, forms) {
    const url = singleWebLink(forms);
    const id = topicBoxId;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !box.contains(sel.getRangeAt(0).commonAncestorContainer)) return false;
    const range = sel.getRangeAt(0);
    const selected = range.toString();
    // A mark in place of the selection, to read what is before and after it as the box's own commit reads the text (`innerText`, line breaks included).
    const mark = document.createTextNode('\uE000');
    range.deleteContents();
    range.insertNode(mark);
    const [head, tail = ''] = box.innerText.split('\uE000');
    const data = pathTo(id).at(-1);
    // A new topic still holding its first words is selected as a whole: those words are no name for the link.
    const initial = selected === handlers.t('New topic') && !head && !tail ? '' : selected;
    box.textContent = data.topic;
    finishEdit();
    handlers.askLinkName(url, { initial }, name => {
      if (disposed || !pathTo(id)) return;
      const insert = name === null ? forms.text.replace(/\r\n?/g, '\n') : markdownLink(name, url);
      const full = head + insert + tail;
      const text = full.trim();
      const caret = Math.max(0, Math.min(text.length, head.length + insert.length - (full.length - full.trimStart().length)));
      const tpc = showTopic(id);
      if (text !== tpc.nodeObj.topic) mind.reshapeNode(tpc, { topic: text });
      editTopic(mind.findEle(id));
      const next = editBox();
      if (next && next.firstChild) window.getSelection().collapse(next.firstChild, caret);
    });
    return true;
  }

  // Keys. The listener is on the document, in the capture phase, so that nothing under the view (the terminal) sees them.
  function onKeydown(event) {
    if (disposed || handlers.isBlocked()) return;
    // While the handle of a picture is dragged, Escape puts the old size back and no other key does anything.
    if (pictureTools && pictureTools.dragging()) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') pictureTools.cancel();
      return;
    }
    const target = event.target;
    const box = editBox();
    if (box && (target === box || box.contains(target))) {
      // The library commits on Enter unless event.isComposing; Safari reports the Enter that ends a composition with keyCode 229 and isComposing false.
      if (event.isComposing || event.keyCode === 229) event.stopPropagation();
      return;
    }
    if (target.closest && target.closest('.MuiModal-root')) return;
    if (target.matches && target.matches(TEXT_FIELD) && !target.closest('.xterm')) return;
    if (target.closest && target.closest('button, a') && (event.key === 'Tab' || event.key === 'Enter' || event.key === ' ')) return; // a focused button keeps its own keys
    const action = actionFor(event, APPLE);
    if (!action) return;
    // A character goes on to the topic editor that it opens; everything else is ours alone.
    if (action === 'type') {
      event.stopPropagation();
      if (!document.activeElement || !document.activeElement.closest('.mm-canvas')) mind.container.focus({ preventScroll: true });
      actions.type();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (target.closest && target.closest('.xterm')) mind.container.focus({ preventScroll: true });
    // Space held with a drag moves the map; Space pressed and let go without a drag edits the selected topic, on its release ("Mouse" in
    // docs/design/mind-maps.md). The library's own Space flag is set here, because this handler keeps the key from reaching it.
    if (action === 'edit' && event.key === ' ') {
      if (!space.held) { space.held = true; space.panned = false; mind.spacePressed = true; mind.container.classList.add('space-pressed'); }
      return;
    }
    actions[action]();
  }
  const space = { held: false, panned: false };
  function releaseSpace(edit) {
    if (!space.held) return;
    space.held = false;
    mind.spacePressed = false;
    mind.container.classList.remove('space-pressed');
    if (edit && !space.panned && !disposed && !handlers.isBlocked()) actions.edit();
  }
  function onKeyup(event) { if (event.key === ' ' && space.held) { event.preventDefault(); event.stopPropagation(); releaseSpace(true); } }
  function onSpacePointer(event) { if (space.held && event.button === 0) space.panned = true; }
  function onWindowBlur() { releaseSpace(false); }

  async function readSystemClipboard() {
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

  const isTextTarget = event => {
    const t2 = event.target;
    return (t2 && t2.matches && t2.matches(TEXT_FIELD)) || isEditing();
  };
  function onCopy(event) {
    if (disposed || handlers.isBlocked() || isTextTarget(event) || !selection().length || !event.clipboardData) return;
    for (const [type, value] of Object.entries(clipboardPayload(copiedNodes()))) {
      try { event.clipboardData.setData(type, value); } catch { /* a browser that refuses our own type still gets text and HTML */ }
    }
    event.preventDefault();
    event.stopPropagation();
    actions.copyTopics();
    if (event.type === 'cut') { rememberCut(); actions.remove(); }
  }
  // A picture on the selected topic: scaled down and kept in the map ("Pictures on topics" in docs/design/mind-maps.md). One topic at a time; the pictures of a map
  // share a budget (the map's own limit is 8 MB), and a topic's old picture is not counted when it is replaced. One undo step, like any other change.
  async function setPicture(blob) {
    if (disposed) return false;
    if (selection().length > 1) { handlers.notify(handlers.t('Select one topic for the picture')); return false; }
    const tpc = ensure();
    if (!tpc) return false;
    finishEdit();
    try {
      const used = imageChars(mind.nodeData) - imageChars({ image: tpc.nodeObj.image });
      const image = await compressImage(blob);
      if (used + image.url.length > IMAGE.budgetChars) throw new ImageError('This map holds as many pictures as it can. Remove one first.');
      if (disposed) return false;
      await mind.reshapeNode(tpc, { image });
      changed();
      return true;
    } catch (error) {
      handlers.notify(handlers.t(error instanceof ImageError ? error.message : 'The picture could not be added'));
      return false;
    }
  }
  async function removePicture(topic) {
    const tpc = topic || current();
    if (!tpc || !tpc.nodeObj.image) return;
    finishEdit();
    await mind.reshapeNode(tpc, { image: undefined });
    changed();
    if (document.activeElement && document.activeElement.closest && document.activeElement.closest('.mm-pic-tools')) mind.container.focus({ preventScroll: true }); // the button is gone
  }
  // The shown size of a picture, one undo step; `width` and `height` are the shown size, as when the picture is added.
  async function resizePicture(tpc, size) {
    const image = tpc && tpc.nodeObj.image;
    if (!image || (size.width === image.width && size.height === image.height)) return;
    await mind.reshapeNode(tpc, { image: { ...image, width: size.width, height: size.height } });
    changed();
  }
  // The four sizes of "Picture size" in the More menu for the current topic's picture, or null.
  function pictureSizeChoices() {
    const tpc = current();
    const image = tpc && tpc.nodeObj.image;
    if (!image) return null;
    const natural = naturalSize(tpc.querySelector('img'));
    return pictureSizes(natural.width, natural.height, image.width, image.height);
  }
  async function setPictureSize(key) {
    const tpc = current();
    const choice = (pictureSizeChoices() || []).find(item => item.key === key);
    if (!tpc || !choice) return;
    finishEdit();
    await resizePicture(tpc, { width: choice.width, height: choice.height });
  }
  function onPaste(event) {
    if (disposed || handlers.isBlocked() || !event.clipboardData) return;
    const data = event.clipboardData;
    const get = type => { try { return data.getData(type) || ''; } catch { return ''; } };
    const forms = { custom: get(CLIPBOARD_TYPE), html: get('text/html'), text: get('text/plain') };
    const link = handlers.askLinkName ? singleWebLink(forms) : '';
    const box = editBox();
    if (link && box && box === topicBox && box.contains(event.target)) {
      if (pasteLinkIntoBox(box, forms)) { event.preventDefault(); event.stopPropagation(); }
      return;
    }
    if (isTextTarget(event)) return;
    // A picture alone (a screenshot, "Copy image") goes on the selected topic. Text with a picture (a page copied from a browser) stays text, as before.
    if (!forms.custom && !forms.text.trim()) {
      const file = [...(data.files || [])].find(item => /^image\//.test(item.type));
      if (file) { event.preventDefault(); event.stopPropagation(); void setPicture(file); return; }
    }
    if (!forms.custom && !forms.html && !forms.text.trim()) return;
    event.preventDefault();
    event.stopPropagation();
    if (link) pasteLinkAsTopic(forms); else pasteFound(forms);
  }

  // The picture of the selected topic gets a remove button and a resize handle ("Pictures on topics" in docs/design/mind-maps.md).
  const pictureTarget = () => {
    const list = selection();
    const tpc = list.length === 1 ? list[0] : null;
    return tpc && !isEditing() && tpc.isConnected && tpc.nodeObj && tpc.nodeObj.image && tpc.querySelector('img') ? tpc : null;
  };
  pictureTools = attachPictureTools(mind, host, { target: pictureTarget, resize: (tpc, size) => resizePicture(tpc, size), remove: tpc => removePicture(tpc), t: handlers.t });

  const onOperation = op => {
    if (op.name === 'beginEdit') { topicBox = editBox(); topicBoxId = op.target.id; } else changed();
    pictureTools.refresh();
  };
  mind.bus.addListener('operation', onOperation);
  const onSelection = () => { queueMicrotask(() => { if (!disposed) { handlers.onSelection(); pictureTools.refresh(); } }); };
  for (const name of ['selectNodes', 'selectNewNode', 'unselectNodes']) mind.bus.addListener(name, onSelection);
  const unhistory = mind.historyStack ? mind.historyStack.subscribe(() => { if (!disposed) { handlers.onSelection(); pictureTools.refresh(); } }) : () => {};

  // The library draws a topic anew when it changes, and then draws the lines ('linkDiv'): the marks are put back there. A mark that changes a topic's size
  // asks for the lines once more, after which nothing changes.
  let relayout = false;
  const redrawLines = () => {
    if (relayout) return;
    relayout = true;
    queueMicrotask(() => { relayout = false; if (!disposed) { mind.linkDiv(); pictureTools.refresh(); } });
  };
  const onLinkDiv = () => { if (markTopics()) redrawLines(); };
  mind.bus.addListener('linkDiv', onLinkDiv);
  // The task or session side changed: only the linked topics that are drawn are looked at again, once a frame (and none while the page is hidden: no frames).
  let taskFrame = 0;
  const redraw = () => {
    if (disposed || taskFrame) return;
    taskFrame = requestAnimationFrame(() => {
      taskFrame = 0;
      if (!disposed && markTopics(mind.nodes.querySelectorAll('.me-tpc[data-task], .me-tpc[data-session]'))) redrawLines();
    });
  };
  const unsubscribeTasks = tasks && tasks.subscribe ? tasks.subscribe(redraw) : null;
  const unsubscribeSessions = sessions && sessions.subscribe ? sessions.subscribe(redraw) : null;

  // A press on the mark is not a press on the topic: a mouse neither selects, drags nor edits through it, and a click opens the task menu. A finger is
  // handled in touch.js, so a drag or a long press that starts on the mark works as on the rest of the topic.
  const markOf = target => (target && target.closest ? target.closest('.mm-task, .mm-session') : null);
  const onMarkPress = event => { if (markOf(event.target) && event.button === 0 && (event.pointerType === undefined || event.pointerType === 'mouse')) event.stopPropagation(); };
  const onMarkDouble = event => { if (markOf(event.target)) { event.preventDefault(); event.stopPropagation(); } };
  const onMarkClick = event => {
    const mark = markOf(event.target);
    if (!mark) return;
    event.preventDefault();
    event.stopPropagation();
    const tpc = mark.closest('.me-tpc');
    const source = mark.classList.contains('mm-session') ? sessions : tasks;
    if (event.detail > 1 || !tpc || !source || !source.available || handlers.isBlocked()) return;
    finishEdit();
    if (selection().length !== 1 || selection()[0] !== tpc) select(tpc);
    if (source === sessions) handlers.onSessionMenu(mark, tpc.nodeObj.id);
    else handlers.onTaskMenu(mark, tpc.nodeObj.id);
  };
  host.addEventListener('pointerdown', onMarkPress, true);
  host.addEventListener('mousedown', onMarkPress, true);
  host.addEventListener('dblclick', onMarkDouble, true);
  host.addEventListener('click', onMarkClick, true);

  // A topic of the data by its id, with the topics above it (the root first): collapsed branches are in the data and not on the screen.
  const pathTo = id => topicsTo(mind.nodeData, id);
  // Opens the collapsed topics above `id` and returns its element, or null when the map has no such topic.
  function showTopic(id) {
    const path = pathTo(id);
    if (!path) return null;
    for (const node of path.slice(0, -1)) if (node.expanded === false) mind.expandNode(mind.findEle(node.id), true);
    return mind.findEle(id);
  }
  // Selects a topic and brings it to the middle of the canvas, at a size that can be read.
  function reveal(id) {
    finishEdit();
    const tpc = showTopic(id);
    if (!tpc) return false;
    if (mind.scaleVal < 0.7) mind.scale(1);
    mind.clearSelection();
    select(tpc);
    const c = mind.container.getBoundingClientRect();
    const r = tpc.getBoundingClientRect();
    mind.move((c.left + c.right) / 2 - (r.left + r.right) / 2, (c.top + c.bottom) / 2 - (r.top + r.bottom) / 2);
    return true;
  }

  document.addEventListener('keydown', onKeydown, true);
  document.addEventListener('keyup', onKeyup, true);
  document.addEventListener('pointerdown', onSpacePointer, true);
  window.addEventListener('blur', onWindowBlur);
  document.addEventListener('copy', onCopy, true);
  document.addEventListener('cut', onCopy, true);
  document.addEventListener('paste', onPaste, true);
  // A click on a link in a topic opens it (the page's own way of opening a link, `OpenLink`: the Mac, iPhone and Android apps have their own handler) and
  // selects or edits nothing: the library takes no part in a press on the link. A press that panned the map is not a click on the link.
  const onLinkClick = event => {
    const link = linkOf(event.target);
    if (!link || !mind.container.contains(link)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.detail > 1 || (mind.panHelper && mind.panHelper.moved)) return; // the second click of a double click opens nothing more
    const url = link.getAttribute('href');
    if (typeof OpenLink !== 'undefined' && OpenLink.open(url)) return; // eslint-disable-line no-undef
    window.open(url, '_blank', 'noopener,noreferrer');
  };
  mind.container.addEventListener('click', onLinkClick, true);
  // The topic menu ("Topic menu" in docs/design/mind-maps.md): a right click (here) or a long press of a finger (touch.js) on a topic selects it and asks the page for the
  // menu: the path of the topic and its branch as plain data. The page opens the menu; nothing here knows its entries.
  function openTopicMenu(tpc) {
    if (disposed || handlers.isBlocked() || !handlers.onTopicMenu || !tpc || !tpc.nodeObj || !tpc.isConnected) return;
    finishEdit();
    if (selection().length !== 1 || selection()[0] !== tpc) select(tpc);
    const node = JSON.parse(mind.stringifyData(tpc.nodeObj));
    handlers.onTopicMenu({ anchor: tpc, done: doneMenu(mind.nodeData, tpc.nodeObj.id), title: topicLabel(tpc.nodeObj.topic), path: topicPath(tpc.nodeObj), doc: subtreeDoc(node), nodeData: node });
  }
  // The library's own menu is off (`contextMenu: false`). A mouse: the right button on a topic. Where the system sends the event at the press (macOS), the menu waits for
  // the release and opens only when the pointer stayed, so a right-drag still moves the map (the library keeps that drag, and it swallows the event of a drag that
  // ended; the same drag is read here from the pointer). A touch long press can also send a contextmenu event (Android): it is only kept from showing the system's menu.
  let lastPointer = 'mouse';
  const onPointerType = event => { lastPointer = event.pointerType || 'mouse'; };
  let rightPress = null;
  const dropRightPress = () => {
    if (!rightPress) return;
    window.removeEventListener('pointerup', rightPress.up, true);
    window.removeEventListener('pointermove', rightPress.move, true);
    window.removeEventListener('pointercancel', rightPress.cancel, true);
    rightPress = null;
  };
  const onContextMenu = event => {
    if (disposed || (event.target.closest && event.target.closest('#input-box'))) return; // the text being edited keeps the system's menu
    const tpc = event.target.closest ? event.target.closest('.me-tpc') : null;
    if (!tpc || !tpc.nodeObj || !mind.container.contains(tpc)) return;
    // On macOS a Ctrl+click is a click with the Control key (the library's multi-select) that also sends contextmenu from the left button: no menu for it, and the click is left alone.
    if (event.ctrlKey && event.button === 0 && lastPointer === 'mouse') { event.preventDefault(); return; }
    event.preventDefault();
    event.stopPropagation();
    if (lastPointer !== 'mouse') return; // a finger: touch.js opens the menu
    dropRightPress();
    if (!(event.buttons & 2)) { openTopicMenu(tpc); return; }
    const start = { x: event.clientX, y: event.clientY };
    let moved = false;
    const up = () => { dropRightPress(); if (!moved) openTopicMenu(tpc); };
    const move = e => { if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 6) moved = true; };
    rightPress = { up, move, cancel: dropRightPress };
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointercancel', dropRightPress, true);
  };
  mind.container.addEventListener('pointerdown', onPointerType, true);
  mind.container.addEventListener('contextmenu', onContextMenu, true);
  const detachTouch = attachTouch(mind, { editing: isEditing, finishEdit, requestEdit: tpc => editTopic(tpc), onDragEnd: () => handlers.onSelection(), onLongPress: tpc => openTopicMenu(tpc) });

  // The on-screen keyboard shrinks the canvas: the topic being edited stays in view.
  const observer = new ResizeObserver(() => {
    const box = editBox();
    if (box && current()) mind.scrollIntoView(current());
  });
  observer.observe(host);

  mind.container.focus({ preventScroll: true });

  return {
    mind,
    actions,
    isEditing,
    finishEdit,
    focus() { mind.container.focus({ preventScroll: true }); },
    getView,
    getDoc() { return plainDoc(JSON.parse(mind.getDataString())); },
    // The root topic's text now (the map's title follows it while the two are the same), without copying the document.
    rootText() {
      const data = mind.isFocusMode && mind.nodeDataBackup ? mind.nodeDataBackup : mind.nodeData; // the library's focus mode draws a branch as the root
      return String((data && data.topic) || '');
    },
    selected: current,
    // The topics from the root to the selected one while exactly one is selected, else null.
    selectedPath() {
      const list = selection();
      return list.length === 1 && list[0].nodeObj ? pathTo(list[0].nodeObj.id) : null;
    },
    // Selects a topic that is shown, without moving the map.
    selectTopic(id) { const tpc = pathTo(id) && mind.findEle(id); if (tpc) select(tpc); },
    reveal,
    markDone,
    toggleDoneGroup(id) { void toggleDoneGroup(id); },
    // The data of a topic, shown or folded away: the library's own object (do not change it).
    topicData(id) { const path = pathTo(id); return path ? path.at(-1) : null; },
    // The link of a topic to a task (`null` removes it), one undo step. Returns false when the map has no such topic.
    async setTask(id, ref) {
      finishEdit();
      const tpc = showTopic(id);
      if (!tpc) return false;
      await mind.reshapeNode(tpc, { task: ref || undefined });
      return true;
    },
    // The topics from the root to `id` (the library's own objects, do not change them), or null.
    topicPathData: id => pathTo(id),
    // Binds a topic to a session (`null` unbinds it), one undo step. Returns false when the map has no such topic.
    async setSession(id, ref) {
      finishEdit();
      const tpc = showTopic(id);
      if (!tpc) return false;
      await mind.reshapeNode(tpc, { session: ref || undefined });
      return true;
    },
    // Sets or clears the sent mark of several topics in one undo step. `marks`: [[topic id, { at } or null]]. Returns whether one changed.
    async setSent(marks) {
      finishEdit();
      let changed = false;
      for (const [id, mark] of marks) {
        const path = pathTo(id);
        if (!path) continue;
        const node = path.at(-1);
        if (JSON.stringify(node.sent) === JSON.stringify(mark || undefined)) continue;
        if (mark) node.sent = { ...mark }; else delete node.sent;
        changed = true;
      }
      // The fields are set above; one operation on the root then records the whole map as one step and draws the marks.
      if (changed) await mind.reshapeNode(mind.findEle(mind.nodeData.id), {});
      return changed;
    },
    canUndo: () => Boolean(mind.historyStack && mind.historyStack.canUndo),
    canRedo: () => Boolean(mind.historyStack && mind.historyStack.canRedo),
    // Sets note, labels or link of the selected topic through the library, so it can be undone.
    setPicture,
    removePicture,
    pictureSizeChoices,
    setPictureSize,
    hasPicture() { const tpc = current(); return Boolean(tpc && tpc.nodeObj.image); },
    async setInfo(tpc, patch) {
      const clean = { ...patch };
      if ('hyperLink' in clean) clean.hyperLink = safeLink(clean.hyperLink);
      await mind.reshapeNode(tpc, clean);
    },
    destroy() {
      disposed = true;
      observer.disconnect();
      detachTouch();
      mind.container.removeEventListener('click', onLinkClick, true);
      if (unsubscribeTasks) unsubscribeTasks();
      if (unsubscribeSessions) unsubscribeSessions();
      cancelAnimationFrame(taskFrame);
      host.removeEventListener('pointerdown', onMarkPress, true);
      host.removeEventListener('mousedown', onMarkPress, true);
      host.removeEventListener('dblclick', onMarkDouble, true);
      host.removeEventListener('click', onMarkClick, true);
      mind.container.removeEventListener('pointerdown', onPointerType, true);
      mind.container.removeEventListener('contextmenu', onContextMenu, true);
      dropRightPress();
      if (pictureTools) pictureTools.destroy();
      unhistory();
      document.removeEventListener('keydown', onKeydown, true);
      document.removeEventListener('keyup', onKeyup, true);
      document.removeEventListener('pointerdown', onSpacePointer, true);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('copy', onCopy, true);
      document.removeEventListener('cut', onCopy, true);
      document.removeEventListener('paste', onPaste, true);
      mind.bus.removeListener('operation', onOperation);
      try { mind.destroy(); } catch { /* the view is going away */ }
      host.innerHTML = '';
    },
  };
}
