// The editor's menus and dialogs of "Topics bound to sessions" (docs/design/mind-map-session-links.md): the entries of a topic, the bind dialog, the send
// dialog and the sent marks. Everything about sessions comes through `options.sessions`; the pure rules are session-send.mjs.
import { sanitizeDoc } from './doc.mjs';
import { saveBody } from './task-badge.mjs';
import { topicLabel } from './topic-menu.mjs';
import { shortName, tagColor } from '../h5-shell/task-order.mjs';
import { SEND_MAX, boundTopic, buildMessage, filterSessions, hasUnsent, sendState, sessionName, stateText } from './session-send.mjs';

const keep = value => (typeof I18n !== 'undefined' && I18n.keep ? I18n.keep(value) : value);

// The views that are open, so a send that fails after its view was left (or the map was read again) still finds the map on screen.
const openViews = new Set();

// Every topic of a stored document, by id.
const eachTopic = (node, visit) => { visit(node); (node.children || []).forEach(child => eachTopic(child, visit)); };

export function createSessionPanel({ sessions, el, tr, say, openDialog, openMenu, call, raw, current, sameMap }) {
  const available = () => Boolean(sessions && sessions.available);
  const resolve = ref => { try { return sessions.resolve(ref); } catch { return null; } };

  // ── The sent marks ──
  // `marks`: [[topic id, { at } | null, onlyAt]]; with `onlyAt` a topic is changed only while its mark is that one (a later send keeps its own).
  async function writeMarks(target, marks) {
    for (const view of openViews) {
      const state = view.current();
      if (!state || !state.editor || state.id !== target.id || state.src.key !== target.key) continue;
      const wanted = marks.filter(([id, , onlyAt]) => !onlyAt || state.editor.topicData(id)?.sent?.at === onlyAt);
      await state.editor.setSent(wanted.map(([id, mark]) => [id, mark]));
      return;
    }
    // The map is not open: the stored one is read, changed and saved, once again when somebody else saved in between.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const map = await call('GET', `${target.base}/${encodeURIComponent(target.id)}`);
      const data = map.data && sanitizeDoc(map.data);
      if (!data) return;
      const by = new Map(marks.map(([id, mark, onlyAt]) => [id, { mark, onlyAt }]));
      let changed = false;
      eachTopic(data.nodeData, node => {
        const entry = by.get(node.id);
        if (!entry || (entry.onlyAt && node.sent?.at !== entry.onlyAt)) return;
        if (entry.mark) node.sent = entry.mark; else delete node.sent;
        changed = true;
      });
      if (!changed) return;
      const answer = await raw('PUT', `${target.base}/${encodeURIComponent(target.id)}`, saveBody({ revision: map.revision, data }));
      if (answer.status < 300) return;
      if (answer.status !== 409) throw new Error('not saved');
    }
  }

  // ── The entries of one topic ──
  function entries(state, topicId) {
    if (!available() || !state.editor) return [];
    const path = state.editor.topicPathData(topicId);
    if (!path) return [];
    const node = path.at(-1);
    const bound = boundTopic(path);
    const clear = node.sent ? { id: 'mm-session-clear', label: 'Clear sent mark', run: () => { void state.editor.setSent([[topicId, null]]); } } : null;
    const bind = label => ({ id: 'mm-session-bind', label, run: () => openBind(state, topicId) });
    if (!bound) return [bind('Bind a session\u2026'), clear].filter(Boolean);
    const resolved = resolve(bound.session);
    const ok = Boolean(resolved && resolved.state === 'ok');
    const reason = ok ? '' : stateText(resolved, tr);
    const name = sessionName(resolved, tr);
    const sendEntry = (id, label, mode, hint = '', off = false) => ({ id, raw: true, label, hint: hint || reason, disabled: !ok || off, run: () => openSend(state, topicId, mode) });
    if (bound !== node) {
      const entry = node.sent
        ? sendEntry('mm-session-send', tr('Send again\u2026'), 'topic')
        : sendEntry('mm-session-send', `${tr('Send to')} ${keep(name)}\u2026`, 'topic');
      return [entry, clear, bind('Bind a session\u2026')].filter(Boolean);
    }
    const info = { id: 'mm-session-info', info: true, raw: true, disabled: true, label: resolved && resolved.state === 'missing' ? tr('Session not found') : name, hint: stateText(resolved, tr) };
    const change = bind('Change session\u2026');
    const unbind = { id: 'mm-session-unbind', label: 'Unbind session', run: () => { void state.editor.setSession(topicId, null); } };
    if (resolved && resolved.state === 'missing') return [info, change, unbind, clear].filter(Boolean);
    const nothing = !node.children || !node.children.length ? tr('No subtopics') : !hasUnsent(node) ? tr('All subtopics are sent') : '';
    return [
      info,
      { id: 'mm-session-open', raw: true, label: tr('Open session'), hint: reason, disabled: !ok, run: () => { if (!sessions.open(bound.session)) say(tr('The session cannot be opened'), 'error'); } },
      sendEntry('mm-session-subtopics', tr('Send subtopics\u2026'), 'subtopics', reason ? '' : nothing, Boolean(nothing)),
      sendEntry('mm-session-send', tr(node.sent ? 'Send again\u2026' : 'Send this topic\u2026'), 'topic'),
      clear, change, unbind,
    ].filter(Boolean);
  }
  function menu(state, anchor, topicId) {
    const list = entries(state, topicId);
    if (list.length) openMenu(anchor, tr('Session'), list);
  }

  // ── "Bind a session": the sessions the page knows, filtered as the person types; Enter picks the first ──
  function openBind(state, topicId) {
    const input = el('input', { id: 'mm-session-search', class: 'mm-input', type: 'search', autocomplete: 'off', placeholder: tr('Search sessions'), 'aria-label': tr('Search sessions') });
    const list = el('div', { class: 'mm-task-list', role: 'group', 'aria-label': tr('Agent sessions') });
    let shown = [];
    let stop = null;
    let handle = null;
    let loading = true;
    const pick = item => { handle.close(); if (sameMap(state)) void current().editor.setSession(topicId, item.ref); };
    const tag = item => {
      const { index, color, background } = tagColor(item.ref.instance);
      return el('span', { class: 'mm-row-tag', translate: 'no', title: item.engineName, 'data-color': String(index), style: `color:${color};background:${background}`, text: shortName(item.engineName) });
    };
    const draw = () => {
      let all = [];
      try { all = sessions.list() || []; } catch { all = []; }
      shown = filterSessions(all, input.value);
      const engines = new Set(all.map(item => item.ref.instance)).size; // one engine needs no name tag
      const focused = list.contains(document.activeElement) ? document.activeElement.dataset.ref : null;
      list.replaceChildren(...(shown.length ? shown.map(item => el('button', { type: 'button', class: 'mm-menu-item mm-menu-item2 mm-task-pick mm-session-pick', translate: 'no', 'data-ref': `${item.ref.instance}|${item.ref.task}|${item.ref.terminal}`, onClick: () => pick(item) },
        el('span', { class: 'mm-menu-label', text: item.name || item.title }),
        el('span', { class: 'mm-session-meta' }, engines > 1 && item.engineName ? tag(item) : null,
          el('span', { class: 'mm-menu-hint', text: [item.title, stateText({ state: 'ok', item }, tr)].filter(Boolean).join(' \u00b7 ') }))))
        : [el('p', { class: 'mm-dialog-caption', role: 'status', text: tr(loading && !all.length ? 'Loading...' : all.length ? 'No matching sessions' : 'No agent sessions') })]));
      if (focused) { const again = [...list.children].find(node => node.dataset.ref === focused); if (again) again.focus(); }
    };
    input.addEventListener('input', draw);
    input.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      if (shown.length) pick(shown[0]);
    });
    const beforeKey = e => { // Up and Down walk from the search field through the sessions
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return false;
      const items = [input, ...list.querySelectorAll('.mm-session-pick')];
      const at = items.indexOf(document.activeElement);
      if (at < 0) return false;
      e.preventDefault();
      e.stopPropagation();
      items[Math.max(0, Math.min(items.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))].focus();
      return true;
    };
    handle = openDialog(tr('Bind a session'), el('div', { class: 'mm-link-task' }, input, list), [{ label: tr('Cancel') }], { beforeKey, onClosed: () => { if (stop) stop(); stop = null; } });
    stop = sessions.subscribe ? sessions.subscribe(draw) : null;
    draw();
    void Promise.resolve(sessions.refresh && sessions.refresh()).then(() => { loading = false; if (stop) draw(); });
  }

  // ── "Send to <session>": the message, editable, and what will happen ──
  function openSend(state, topicId, mode) {
    const path = state.editor && state.editor.topicPathData(topicId);
    if (!path) return;
    const node = path.at(-1);
    const bound = boundTopic(path);
    if (!bound) return;
    const ref = bound.session;
    const source = { key: state.src.key, base: state.src.base, id: state.id };
    const hasChildren = Boolean(node.children && node.children.length);
    let subtopics = hasChildren;
    const drafts = new Map(); // by the switch: what the person typed stays when the switch is turned back
    const built = () => buildMessage(node, { mode, subtopics });
    const area = el('textarea', { id: 'mm-send-text', class: 'mm-input mm-send-text', rows: '8', 'aria-label': tr('Message'), translate: 'no' });
    area.value = built().text;
    const line = el('p', { id: 'mm-send-state', class: 'mm-dialog-caption', role: 'status' });
    const over = el('p', { id: 'mm-send-over', class: 'mm-dialog-caption', role: 'alert', 'data-error': '1', hidden: true });
    let stop = null;
    let handle = null;
    let button = null;
    let sending = false;
    const draw = () => {
      const state_ = sendState(resolve(ref), tr);
      if (line.textContent !== state_.line) line.textContent = state_.line;
      const length = area.value.length;
      over.hidden = length <= SEND_MAX;
      if (!over.hidden) over.textContent = `${tr('The message is too long')} (${length} / ${SEND_MAX})`;
      if (button) button.disabled = sending || state_.disabled || !area.value.trim() || length > SEND_MAX;
    };
    const toggle = mode === 'topic' && hasChildren ? el('button', { type: 'button', id: 'mm-send-subtopics', class: 'mm-switch-row', role: 'switch', 'aria-checked': String(subtopics), onClick: () => {
      drafts.set(subtopics, area.value);
      subtopics = !subtopics;
      toggle.setAttribute('aria-checked', String(subtopics));
      area.value = drafts.has(subtopics) ? drafts.get(subtopics) : built().text;
      draw();
    } }, el('span', { text: tr('Include subtopics') }), el('span', { class: 'mm-switch', 'aria-hidden': 'true' })) : null;
    area.addEventListener('input', draw);
    const send = async close => {
      if (sending || button.disabled) return;
      sending = true;
      over.hidden = true;
      draw();
      const { ids } = built();
      let result;
      try { result = await sessions.send(ref, area.value, { mapTitle: state.title, topicText: topicLabel(bound.topic) }); } catch (error) {
        sending = false;
        draw();
        over.hidden = false;
        over.textContent = (error && error.message) || tr('The message could not be sent.');
        return;
      }
      close();
      const at = new Date().toISOString();
      const previous = ids.map(id => [id, state.editor && state.editor.topicData ? state.editor.topicData(id)?.sent || null : null]);
      const marked = writeMarks(source, ids.map(id => [id, { at }])).catch(() => say(tr('The sent mark could not be saved'), 'error'));
      void Promise.resolve(result.done).then(async run => {
        if (!run || (run.state !== 'failed' && run.state !== 'cancelled')) return;
        await marked;
        await writeMarks(source, previous.map(([id, mark]) => [id, mark, at])).catch(() => say(tr('The sent mark could not be saved'), 'error'));
      });
    };
    const name = sessionName(resolve(ref), tr);
    handle = openDialog(`${tr('Send to')} ${keep(name)}`, el('div', { class: 'mm-send' }, area, toggle, over, line),
      [{ label: tr('Cancel') }, { label: tr('Send'), primary: true, keepOpen: true, run: close => { void send(close); } }], { onClosed: () => { if (stop) stop(); stop = null; }, autoFocus: 'none' });
    button = handle.box.querySelector('.mm-btn-primary');
    button.id = 'mm-send-go';
    stop = sessions.subscribe ? sessions.subscribe(draw) : null;
    draw();
    // With a keyboard the message is typed in at once, at its end; on touch the on-screen keyboard waits for a tap.
    if (matchMedia('(pointer: coarse)').matches) button.focus();
    else { area.focus(); area.setSelectionRange(area.value.length, area.value.length); }
    void Promise.resolve(sessions.refresh && sessions.refresh()).then(() => { if (stop) draw(); });
  }

  const view = { current };
  openViews.add(view);
  return { entries, menu, destroy: () => { openViews.delete(view); } };
}
