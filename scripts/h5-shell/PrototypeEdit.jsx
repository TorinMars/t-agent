import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { api, errorText, named, t, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import { overlay } from './overlay.mjs';
import PrototypeProperties from './PrototypeProperties.jsx';
import { readSelection } from './prototype-properties.mjs';
import TextField from './TextField.jsx';
import { TOUCH } from './theme.mjs';
import { tf } from './prototype-words.mjs';
import { coveredBy,
  PREVIEW_DELAY_MS, applyCode, applyOperation, applyStyles, relativeOf, styleText, applyPlacement, applyScreen, changedRange, cleanValue, POSITIONS, describeElement, eidAtOffset, fromEditor, htmlOf, isDirty, markSource, rangeOf, rebase, saveBody, startDraft,
  stepHistory, toEditor, tooLarge, applyLayer, applyMany, copyElements, describeSelection, normalizeSelection, toggleSelection, styleElements,
} from './prototype-edit-model.mjs';

// The edit mode of a prototype's viewer ("Editing in the page" in docs/design/prototype-editing.md). The truth is the draft of the screens' source held here
// (prototype-edit-model.mjs); the sandboxed screen is only a picture of it: it reports which element was tapped and what was typed, and is told what to show.

// `frameRef`: the iframe that is shown; `screenId`: its screen; `onScreen(id)` shows another screen (undo can go there); `onSaved(prototype)`.
const SAVE_WAIT_MS = 30000; // how long a leave waits for a save before it asks (the request has no time limit of its own)

export function useProtoEdit({ id, ui, frameRef, screenId, onScreen, onSaved }) {
  const [draft, setDraft] = useState(null);
  const [eids, setEids] = useState([]); // the selection, in the order it was chosen; the last one is the primary one (`eid`)
  const eid = eids.length ? eids[eids.length - 1] : 0;
  const clip = useRef([]); // what Copy keeps: the source of elements, in the page's memory
  const [computed, setComputed] = useState({});
  const [report, setReport] = useState(() => ({ computed: {}, all: new Map() })); // what the screen computed of the selected elements
  const [dragged, setDragged] = useState(null); // the styles a drag shows before it is written: the panel's fields follow
  const [typing, setTyping] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(null); // { latest, result }: a save met a newer version
  const [epoch, setEpoch] = useState(0); // the screen is drawn again from the draft
  const [mode, setModeState] = useState('visual'); // 'visual' (tap and style), 'design' (PrototypeDesign.jsx) or 'code' (PrototypeCode.jsx): one draft
  const [placing, setPlacingState] = useState(null); // { kind, drag }: a component of the library waits for its place
  const [free, setFreeState] = useState(false); // design: a placed element lies at a point of its container instead of in the flow
  const [file, setFileState] = useState('html'); // what the code editor shows: the screen's 'html' or the shared 'css'
  const [reveal, setReveal] = useState(null); // { seq, start, end, collapse }: a place of the source the code editor brings into view
  const live = useRef({});
  live.current = { draft, eid, eids, screenId, typing, mode, file, free, placing: live.current.placing || null };
  const built = useRef({ screenId: '', html: '', css: '' }); // what the frame's srcdoc was made from
  const shownRef = useRef({ screenId: '', html: '', css: '', eid: 0 }); // what the screen shows now
  const cursor = useRef(null); // the editor's cursor that has not reached the preview yet
  const lastCursor = useRef(-1);
  const timer = useRef(0);
  const revealSeq = useRef(0);
  const editing = Boolean(draft);
  const dirty = isDirty(draft);

  const send = useCallback(message => {
    const shown = frameRef.current;
    if (shown && shown.contentWindow) shown.contentWindow.postMessage(message, '*');
  }, [frameRef]);

  // The screen is told what waits to be placed: a tap on it then says where (a drag from the library asks by itself).
  const tellPlace = useCallback(() => {
    const now = live.current;
    send({ type: 'tagent-proto-edit-place', active: Boolean(now.placing && !now.placing.drag), free: now.free });
  }, [send]);
  const setPlacing = useCallback(next => {
    live.current = { ...live.current, placing: next };
    setPlacingState(next);
    tellPlace();
  }, [tellPlace]);
  const setFree = useCallback(next => { live.current = { ...live.current, free: next }; setFreeState(next); tellPlace(); }, [tellPlace]);

  // The page's selection becomes `list` (numbers of the shown screen's source, already in order).
  const hold = useCallback(list => {
    const primary = list.length ? list[list.length - 1] : 0;
    live.current = { ...live.current, eid: primary, eids: list };
    setEids(list);
    return primary;
  }, []);
  const choose = useCallback((list, scroll = false) => {
    const primary = hold(list);
    live.current = { ...live.current, typing: false };
    setTyping(false);
    shownRef.current = { ...shownRef.current, eid: primary };
    send({ type: 'tagent-proto-edit-select', eid: primary, eids: list, reveal: scroll });
  }, [hold, send]);
  const select = useCallback((next, scroll = false) => choose(next ? [next] : [], scroll), [choose]);
  // Shift+click, or what a marquee found (`add`: with Shift, to what is selected already). Only numbers of the page's own source count.
  const pickMany = useCallback((list, { add = false, toggle = false } = {}) => {
    const at = live.current;
    if (!at.draft) return;
    const html = htmlOf(at.draft, at.screenId);
    choose(toggle ? toggleSelection(html, at.eids, list[0]) : normalizeSelection(html, add ? [...at.eids, ...list] : list));
  }, [choose]);

  const show = useCallback((start, end = start, collapse = false) => { revealSeq.current += 1; setReveal({ seq: revealSeq.current, start, end, collapse }); }, []);
  // The preview follows the draft: the css, the screen's markup (its scripts do not run again) and the element the editor's cursor is in.
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const now = live.current;
    if (!now.draft) return;
    const shown = shownRef.current;
    const html = htmlOf(now.draft, now.screenId);
    if (now.draft.css !== shown.css) send({ type: 'tagent-proto-edit-css', css: now.draft.css });
    const at = cursor.current;
    cursor.current = null;
    const found = at === null ? 0 : eidAtOffset(toEditor(html), at);
    const list = normalizeSelection(html, at === null ? now.eids : found ? [found] : []);
    const next = list.length ? list[list.length - 1] : 0;
    const redraw = html !== shown.html;
    if (redraw) send({ type: 'tagent-proto-edit-render', html: markSource(html), eid: next, eids: list });
    shownRef.current = { screenId: now.screenId, html, css: now.draft.css, eid: next };
    live.current = { ...now, typing: redraw ? false : now.typing };
    hold(list);
    if (redraw) setTyping(false);
    else if (next !== shown.eid) send({ type: 'tagent-proto-edit-select', eid: next, eids: list, reveal: true });
  }, [send, hold]);
  const schedule = useCallback(() => { clearTimeout(timer.current); timer.current = setTimeout(flush, PREVIEW_DELAY_MS); }, [flush]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const stop = useCallback(() => {
    setDraft(null);
    setEids([]);
    setTyping(false);
    setConflict(null);
    clearTimeout(timer.current);
    live.current = { ...live.current, draft: null, placing: null };
    setPlacingState(null);
  }, []);
  // `first`: the mode it opens in (a computer has no Visual: PrototypeLayers.jsx).
  const start = useCallback((proto, first = 'visual') => {
    live.current = { ...live.current, mode: first };
    setDraft(startDraft(proto)); setEids([]); clip.current = []; setComputed({}); setTyping(false); setModeState(first); setFileState('html'); setReveal(null); setEpoch(value => value + 1);
    cursor.current = null;
    lastCursor.current = -1;
    live.current = { ...live.current, placing: null, free: false };
    setPlacingState(null);
    setFreeState(false);
  }, []);

  // Leaving: asks first when there is something unsaved (it cannot be brought back). true when the edit mode is over, else a promise of that. A save on its way
  // that holds every edit is waited for instead ("Leaving while a save is on its way" in docs/design/prototype-editing.md).
  const flight = useRef(null); // { sent, done }: the save on its way; `done` resolves 'saved', 'conflict' or 'failed'
  const question = useRef(0); // the id of the open "Discard your changes?"
  const leave = useCallback(() => {
    if (!live.current.draft) return true;
    if (!isDirty(live.current.draft)) { stop(); return true; }
    const ask = () => {
      const answer = ui.confirm({ title: t('Discard your changes?'), body: [t('The edits are not saved. This cannot be undone.')], confirmLabel: t('Discard'), destructive: true });
      question.current = ui.get().confirm.id;
      return answer.then(ok => { question.current = 0; if (ok) stop(); return Boolean(ok); });
    };
    const saving_ = flight.current;
    if (!saving_ || !coveredBy(saving_.sent, live.current.draft)) return ask();
    let limit;
    return Promise.race([saving_.done, new Promise(resolve => { limit = setTimeout(resolve, SAVE_WAIT_MS, 'failed'); })]).then(result => {
      clearTimeout(limit);
      if (result === 'conflict') return false; // its own dialog asks what to do with the edits
      // The draft may be rendered anew from the saved version by now (nothing unsaved), or not yet (still the one that was sent).
      const now = live.current.draft;
      if (result === 'saved' && (!now || !isDirty(now) || coveredBy(saving_.sent, now))) { stop(); return true; }
      return ask();
    });
  }, [ui, stop]);
  // The page and the viewer close through this while edits are unsaved (store.mjs openApp/closeApp ask it); a reload asks too.
  useEffect(() => {
    if (!dirty) return undefined;
    ui.appLeave = { ...ui.appLeave, protos: leave };
    const before = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', before);
    return () => { window.removeEventListener('beforeunload', before); if (ui.appLeave) delete ui.appLeave.protos; };
  }, [dirty, leave, ui]);

  // A preview of a drag on the screen (no step of the history); with no styles it is put back as the source has it.
  const preview = useCallback(styles => {
    const now = live.current;
    if (!now.draft || !now.eid) return;
    setDragged(Object.keys(styles).length ? styles : null);
    send({ type: 'tagent-proto-edit-apply', eid: now.eid, style: styleText(htmlOf(now.draft, now.screenId), now.eid, styles) });
  }, [send]);
  // The same for several: { eid: styles }, else every selected one as the source has it.
  const previewMany = useCallback((styles = null) => {
    const now = live.current;
    if (!now.draft) return;
    setDragged(styles);
    const html = htmlOf(now.draft, now.screenId);
    for (const id_ of now.eids) send({ type: 'tagent-proto-edit-apply', eid: id_, style: styleText(html, id_, (styles && styles[id_]) || {}) });
  }, [send]);
  // A step on several (applyMany); the screen is told the changed styles, or is drawn again.
  const operateMany = useCallback(action => {
    const now = live.current;
    if (!now.draft) return false;
    setDragged(null);
    const result = applyMany(now.draft, now.screenId, now.eids, action);
    if (!result.changed) return false;
    setDraft(result.draft);
    live.current = { ...now, draft: result.draft, typing: false };
    setTyping(false);
    const primary = hold(result.eids);
    const html = htmlOf(result.draft, now.screenId);
    shownRef.current = { ...shownRef.current, html, eid: primary };
    if (action.op === 'style' || action.op === 'styles') {
      for (const id_ of result.eids) send({ type: 'tagent-proto-edit-apply', eid: id_, style: styleText(html, id_) });
    } else send({ type: 'tagent-proto-edit-render', html: markSource(html), eid: primary, eids: result.eids });
    return true;
  }, [send, hold]);
  // Copy and paste keep the source of elements in the page's memory (`clip`), and put it on the system clipboard as text when the browser allows.
  const copy = useCallback(() => {
    const now = live.current;
    if (!now.draft) return false;
    const texts = copyElements(htmlOf(now.draft, now.screenId), now.eids);
    if (!texts.length) return false;
    clip.current = texts;
    try { void navigator.clipboard.writeText(texts.join('\n')).catch(() => {}); } catch { /* no clipboard here: the page's own copy stays */ }
    return true;
  }, []);
  const cut = useCallback(() => { if (copy()) operateMany({ op: 'remove' }); }, [copy, operateMany]);
  const paste = useCallback(() => { if (clip.current.length) operateMany({ op: 'paste', texts: clip.current }); }, [operateMany]);
  const clipped = useCallback(() => clip.current.length > 0, []);
  // Several properties as one step (the end of a resize or a move, a key press).
  const restyle = useCallback((styles, join) => {
    const now = live.current;
    if (!now.draft || !now.eid) return;
    setDragged(null);
    const result = applyStyles(now.draft, now.screenId, now.eid, styles, join);
    if (!result.changed) { preview({}); return; }
    setDraft(result.draft);
    live.current = { ...now, draft: result.draft };
    const html = htmlOf(result.draft, now.screenId);
    shownRef.current = { ...shownRef.current, html, eid: now.eid };
    send({ type: 'tagent-proto-edit-apply', eid: now.eid, style: styleText(html, now.eid) });
  }, [send, preview]);
  // The selection a key moves to; returns false when there is none that way.
  const step = useCallback(to => {
    const now = live.current;
    if (!now.draft || !now.eid) return false;
    const next = relativeOf(htmlOf(now.draft, now.screenId), now.eid, to);
    if (next) select(next, true);
    return Boolean(next);
  }, [select]);

  const operate = useCallback(action => {
    const now = live.current;
    if (!now.draft || !now.eid) return;
    if (now.eids.length > 1) { operateMany(action); return; }
    const result = applyOperation(now.draft, now.screenId, now.eid, action);
    if (!result.changed) return;
    setDraft(result.draft);
    live.current = { ...now, draft: result.draft, eid: result.eid, eids: result.eid ? [result.eid] : [] };
    const html = htmlOf(result.draft, now.screenId);
    shownRef.current = { ...shownRef.current, html, eid: result.eid };
    if (action.op === 'style' || action.op === 'text') {
      const about = describeElement(html, result.eid);
      const style = about ? Object.entries(about.style).map(([name, value]) => `${name}: ${value}`).join('; ') : '';
      send({ type: 'tagent-proto-edit-apply', eid: result.eid, style, ...(action.op === 'text' && !action.typed ? { text: action.value } : {}) });
    } else {
      setEids(result.eid ? [result.eid] : []);
      setTyping(false);
      send({ type: 'tagent-proto-edit-render', html: markSource(html), eid: result.eid });
    }
  }, [send, operateMany]);

  const lastScreen = useRef(screenId);
  // A change of the design canvas: the css first (a component brings the kit), then the screen is drawn again with the placed element selected.
  const drawn = useCallback(result => {
    const now = live.current;
    const html = htmlOf(result.draft, now.screenId);
    const list = result.eids || (result.eid ? [result.eid] : []);
    const primary = list.length ? list[list.length - 1] : 0;
    live.current = { ...now, draft: result.draft, eid: primary, eids: list, typing: false };
    setDraft(result.draft);
    setEids(list);
    setTyping(false);
    if (result.draft.css !== shownRef.current.css) send({ type: 'tagent-proto-edit-css', css: result.draft.css });
    send({ type: 'tagent-proto-edit-render', html: markSource(html), eid: primary, eids: list });
    shownRef.current = { screenId: now.screenId, html, css: result.draft.css, eid: primary };
    return true;
  }, [send]);
  const placement = useCallback(action => {
    const now = live.current;
    if (!now.draft) return false;
    const result = applyPlacement(now.draft, now.screenId, action);
    return result.changed && drawn(result);
  }, [drawn]);
  // A change of the layers panel (names, marks, group, ungroup, a dragged row).
  const layer = useCallback(action => {
    const now = live.current;
    if (!now.draft) return false;
    const result = applyLayer(now.draft, now.screenId, now.eids, action);
    return result.changed && drawn(result);
  }, [drawn]);
  // Add, rename, delete, reorder screens and set the start one. A screen that is shown anew is drawn from the draft when its frame loads.
  const screens = useCallback(action => {
    const now = live.current;
    if (!now.draft) return false;
    const result = applyScreen(now.draft, action, now.screenId);
    if (!result.changed) return false;
    live.current = { ...now, draft: result.draft, screenId: result.screen, ...(result.screen === now.screenId ? {} : { eid: 0, eids: [] }) };
    setDraft(result.draft);
    if (result.screen !== now.screenId) { lastScreen.current = result.screen; setEids([]); setTyping(false); cursor.current = null; setReveal(null); onScreen(result.screen); }
    return true;
  }, [onScreen]);

  const history = useCallback(direction => {
    const now = live.current;
    if (!now.draft) return;
    const step = stepHistory(now.draft, direction, now.screenId, now.eid, now.eids);
    if (!step) return;
    // Never a selection of elements that are gone.
    const list = normalizeSelection(htmlOf(step.draft, step.screen), step.eids);
    const primary = list.length ? list[list.length - 1] : 0;
    clearTimeout(timer.current);
    cursor.current = null;
    lastCursor.current = -1;
    setDraft(step.draft);
    live.current = { ...now, draft: step.draft, eid: primary, eids: list, screenId: step.screen, file: now.mode === 'code' ? step.file : now.file };
    setEids(list);
    setTyping(false);
    if (step.screen !== now.screenId) { lastScreen.current = step.screen; onScreen(step.screen); } // the frame of the other screen is drawn from the draft when it loads
    else {
      const html = htmlOf(step.draft, step.screen);
      const shown = shownRef.current;
      if (step.draft.css !== shown.css) send({ type: 'tagent-proto-edit-css', css: step.draft.css });
      if (html !== shown.html) send({ type: 'tagent-proto-edit-render', html: markSource(html), eid: primary, eids: list });
      else send({ type: 'tagent-proto-edit-select', eid: primary, eids: list });
      shownRef.current = { screenId: step.screen, html, css: step.draft.css, eid: primary };
    }
    if (now.mode === 'code') {
      const textOf = from => toEditor(step.file === 'css' ? from.css : htmlOf(from, step.screen));
      const range = changedRange(textOf(now.draft), textOf(step.draft));
      setFileState(step.file);
      if (range) show(range.start, range.end, true);
    }
  }, [send, onScreen, show]);

  // The code editor's text (`value` as the textarea has it) and cursor.
  const code = useCallback((value, at) => {
    const now = live.current;
    if (!now.draft) return;
    const source = now.file === 'css' ? now.draft.css : htmlOf(now.draft, now.screenId);
    const result = applyCode(now.draft, { file: now.file, screenId: now.screenId, text: fromEditor(value, source), eid: now.eid });
    if (!result.changed) return;
    setDraft(result.draft);
    live.current = { ...now, draft: result.draft };
    cursor.current = now.file === 'html' ? at : null;
    lastCursor.current = at;
    schedule();
  }, [schedule]);
  const cursorAt = useCallback(at => {
    if (live.current.file !== 'html' || at === lastCursor.current) return;
    lastCursor.current = at;
    cursor.current = at;
    schedule();
  }, [schedule]);
  const setFile = useCallback(next => { flush(); lastCursor.current = -1; setReveal(null); live.current = { ...live.current, file: next }; setFileState(next); }, [flush]);
  const setMode = useCallback(next => {
    const now = live.current;
    if (!now.draft || next === now.mode) return;
    flush();
    setPlacing(null);
    send({ type: 'tagent-proto-edit-inline', eid: live.current.eid, active: false });
    lastCursor.current = -1;
    setReveal(null);
    if (next === 'code' && live.current.eids.length > 1) choose([live.current.eid]); // the source marks one element
    live.current = { ...live.current, mode: next, file: 'html' };
    setModeState(next);
    setFileState('html');
    if (next === 'code' && live.current.eid) {
      const range = rangeOf(toEditor(htmlOf(now.draft, now.screenId)), live.current.eid);
      if (range) show(range.start, range.end);
    }
  }, [flush, send, show, setPlacing, choose]);
  // Draws the frame again from the draft, which runs the screen's scripts again.
  const reload = useCallback(() => { flush(); setEpoch(value => value + 1); }, [flush]);
  const setBuilt = useCallback((id_, html, css) => {
    built.current = { screenId: id_, html, css };
    shownRef.current = { screenId: id_, html, css, eid: 0 };
  }, []);

  // What the shown screen says in edit mode. The caller has checked that the message comes from the shown iframe.
  const handle = useCallback(data => {
    const now = live.current;
    if (!now.draft) return;
    if (data.type === 'tagent-proto-edit-selected') {
      const next = Number.isSafeInteger(data.eid) && describeElement(htmlOf(now.draft, now.screenId), data.eid) ? data.eid : 0;
      const values = data.computed && typeof data.computed === 'object' ? data.computed : {};
      if (data.shift === true) { if (next) pickMany([next], { toggle: true }); return; } // Shift+click
      // `echo`: the screen's answer to the page's own selection, which the page holds already. Else a tap or a drag chose one element.
      const tapped = data.echo !== true && (next !== now.eid || now.eids.length > 1);
      if (tapped) {
        hold(next ? [next] : []);
        shownRef.current = { ...shownRef.current, eid: next };
      } else if (next !== live.current.eid) return;
      // A tap on the screen shows the element's source; not while the person is in the editor itself.
      if (tapped && now.mode === 'code' && next && !(document.activeElement && document.activeElement.id === 'h5-proto-code-text')) {
        const range = rangeOf(toEditor(htmlOf(now.draft, now.screenId)), next);
        cursor.current = null;
        setFileState('html');
        if (range) show(range.start, range.end);
      }
      // A tap that reached the screen before the message that something waits for its place: it is that place, so the screen is asked about it.
      const at = data.at;
      if (at && now.mode === 'design' && now.placing && !now.placing.drag && Number.isFinite(at.x) && Number.isFinite(at.y)) send({ type: 'tagent-proto-edit-hit', x: at.x, y: at.y, free: now.free, drop: true });
      setComputed(Object.fromEntries(Object.entries(values).filter(([, value]) => typeof value === 'string').map(([name, value]) => [name, value.slice(0, 80)])));
      setReport(readSelection(data));
    } else if (data.type === 'tagent-proto-edit-drop-at' || data.type === 'tagent-proto-edit-move') {
      // Where the screen says something lands. It only names an element, a side and a point; anything else is ignored.
      if (now.mode !== 'design') return;
      const moving = data.type === 'tagent-proto-edit-move';
      const target = moving ? data.target : data.eid;
      const html = htmlOf(now.draft, now.screenId);
      const known = target === 0 || (Number.isSafeInteger(target) && Boolean(describeElement(html, target)));
      const usable = known && POSITIONS.includes(data.position);
      // Several are dragged: all go to that place.
      if (moving && now.eids.length > 1 && now.eids.includes(data.eid)) { if (usable) operateMany({ op: 'place', target, position: data.position }); return; }
      const at = now.free && usable ? { x: Number(data.x) || 0, y: Number(data.y) || 0, anchor: data.anchor === true } : null;
      if (moving) {
        if (usable && data.eid === now.eid) placement({ eid: data.eid, target, position: data.position, free: at });
      } else if (data.drop === true && now.placing) {
        const { kind } = now.placing;
        setPlacing(null);
        if (usable) placement({ kind, target, position: data.position, free: at });
      }
    } else if (data.type === 'tagent-proto-edit-text' && now.typing && data.eid === now.eid && typeof data.text === 'string') {
      operate({ op: 'text', value: data.text.slice(0, 20000), typed: true });
    } else if (data.type === 'tagent-proto-edit-inline' && data.eid === now.eid) {
      live.current = { ...now, typing: data.active === true };
      setTyping(data.active === true);
    }
    else if (data.type === 'tagent-proto-edit-key') {
      if (data.key === 'undo' || data.key === 'redo') history(data.key);
      else if (data.key === 'escape') { if (now.placing) setPlacing(null); else select(0); }
      else if (data.key === 'delete') operate({ op: 'remove' });
      else if (now.mode === 'design' && now.eid && data.key === 'ungroup' && now.eids.length === 1) layer({ op: 'ungroup', eids: now.eids });
      else if (now.mode === 'design' && now.eid && (data.key === 'group' || data.key === 'stack')) layer({ op: data.key, eids: now.eids });
    }
  }, [operate, history, select, show, placement, setPlacing, send, layer, hold, pickMany, operateMany]);

  // Undo, redo and Delete on a computer's keyboard while the focus is on the page (the screen relays its own).
  useEffect(() => {
    if (!editing) return undefined;
    const onKey = event => {
      if (event.defaultPrevented || (event.target.closest && event.target.closest('input, textarea, select, [contenteditable]'))) return;
      const key = event.key.toLowerCase();
      const mod = event.metaKey || event.ctrlKey;
      if (mod && (key === 'z' || key === 'y')) { event.preventDefault(); history(key === 'y' || event.shiftKey ? 'redo' : 'undo'); }
      else if (!mod && (key === 'delete' || key === 'backspace') && live.current.eid) { event.preventDefault(); operate({ op: 'remove' }); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, history, operate]);

  // A screen that is shown (again) is told the selection again; another screen starts with none.
  useEffect(() => {
    if (lastScreen.current === screenId) return;
    lastScreen.current = screenId;
    cursor.current = null;
    lastCursor.current = -1;
    setReveal(null);
    live.current = { ...live.current, eid: 0, eids: [] };
    setEids([]);
    setTyping(false);
  }, [screenId]);
  // A frame that was (re)loaded shows what its srcdoc was made from and no selection: it is brought up to the draft.
  const loaded = useCallback(() => {
    if (!live.current.draft) return;
    shownRef.current = { ...built.current, eid: 0 };
    tellPlace();
    flush();
  }, [flush, tellPlace]);

  const saveDraft = useCallback(async current => {
    setSaving(true);
    let settle;
    let result = 'failed';
    flight.current = { sent: current, done: new Promise(resolve => { settle = resolve; }) };
    try {
      const saved = await api('PUT', `/api/prototypes/${encodeURIComponent(id)}`, saveBody(current));
      // The draft goes on from the saved version; undo still goes back past the save. What was typed while the save ran stays, as unsaved.
      const next = startDraft(saved);
      result = 'saved';
      // A question that is open is answered by a save that holds every edit: nothing is left to discard.
      if (question.current && coveredBy(current, live.current.draft)) ui.answerConfirm(true, question.current);
      setDraft(previous => {
        if (!previous) return previous;
        const typed = !coveredBy(current, previous);
        return { ...next, ...(typed ? { screens: previous.screens, css: previous.css, start: previous.start, coded: previous.coded } : {}), past: previous.past, future: previous.future };
      });
      setConflict(null);
      onSaved(saved);
      ui.notify(tf('Saved as version {1}', saved.version), 'success');
    } catch (error) {
      if (error && error.data && error.data.error === 'PROTOTYPE_CONFLICT') {
        result = 'conflict';
        try {
          const latest = await api('GET', `/api/prototypes/${encodeURIComponent(id)}`);
          setConflict({ latest, result: rebase(current, latest) });
        } catch (failed) { ui.notify(errorText(failed), 'error'); }
      } else ui.notify(errorText(error), 'error');
    } finally { setSaving(false); flight.current = null; settle(result); }
  }, [id, ui, onSaved]);
  const over = useMemo(() => (draft ? tooLarge(draft) : []), [draft]);
  const save = () => { if (draft && dirty && !saving && !over.length) void saveDraft(draft); };

  const about = useMemo(() => (!draft || !eid ? null : eids.length > 1 ? describeSelection(htmlOf(draft, screenId), eids) : describeElement(htmlOf(draft, screenId), eid)), [draft, eid, eids, screenId]);

  const conflictDialog = (
    <Dialog id="h5-proto-conflict" open={Boolean(conflict)} onClose={() => setConflict(null)} fullWidth maxWidth="xs" aria-labelledby="h5-proto-conflict-title" sx={{ zIndex: 1500 }}>
      <DialogTitle id="h5-proto-conflict-title">{t('A newer version was pushed')}</DialogTitle>
      {conflict ? (
        <DialogContent>
          <DialogContentText variant="body2">
            {conflict.result.draft
              ? tf('What you edited did not change in version {1}. Your changes can be saved on top of it.', conflict.latest.version)
              : tf('Version {1} changed what you edited too: {2}. Your changes are not saved. Discard them to see the new version, or keep editing and copy what you need.', conflict.latest.version,
                [...conflict.result.conflicts, ...(conflict.result.cssConflict ? [t('Shared CSS')] : []), ...(conflict.result.orderConflict ? [t('Screen order')] : []), ...(conflict.result.startConflict ? [t('Start screen')] : [])].join(', '))}
          </DialogContentText>
        </DialogContent>
      ) : null}
      <DialogActions>
        <Button id="h5-proto-conflict-keep" onClick={() => setConflict(null)}>{t('Keep editing')}</Button>
        {conflict && conflict.result.draft ? (
          <Button id="h5-proto-conflict-apply" variant="contained" disabled={saving} onClick={() => {
            const next = conflict.result.draft;
            onSaved(conflict.latest);
            setDraft(next);
            select(0);
            setEpoch(value => value + 1);
            void saveDraft(next);
          }}>{tf('Save on version {1}', conflict.latest.version)}</Button>
        ) : null}
        {conflict && !conflict.result.draft ? (
          <Button id="h5-proto-conflict-discard" color="error" onClick={() => { onSaved(conflict.latest); stop(); }}>{t('Discard my changes')}</Button>
        ) : null}
      </DialogActions>
    </Dialog>
  );

  // What is selected right now, for what a message of the screen asks before the page has drawn again.
  const now = useCallback(() => {
    const at = live.current;
    const list = at.draft ? at.eids : [];
    const html = at.draft ? htmlOf(at.draft, at.screenId) : '';
    return { eid: at.draft ? at.eid : 0, eids: list, typing: at.typing, html, about: list.length ? describeElement(html, at.eid) : null, items: list.map(item => describeElement(html, item)).filter(Boolean) };
  }, []);

  return {
    now, choose, pickMany, operateMany, previewMany, copy, cut, paste, clipped, eids, editing, draft, dirty, eid, about, computed, report, dragged, typing, saving, epoch, mode, file, reveal, over, start, leave, stop, select, operate, history, handle, loaded, save, conflictDialog, send,
    setMode, setFile, code, preview, restyle, step, cursorAt, reload, built: setBuilt, placing, setPlacing, free, setFree, placement, screens, layer,
  };
}

// The app bar of the edit mode (it takes the place of the viewer's).
// `computer`: the wide layout with a mouse, where Design is Visual and Design in one (PrototypeLayers.jsx); `layersButton` shows and hides its left panel.
export function EditBar({ edit, title, phone, deviceControls, canvasButton = null, computer = false, layersButton = null }) {
  return (
    <AppBar position="static" color="inherit" elevation={0} sx={{ backgroundImage: overlay(1), borderBottom: 1, borderColor: 'divider', flex: '0 0 auto' }}>
      <Toolbar id="h5-proto-edit-bar" sx={{ gap: 0.5, minHeight: phone ? 56 : 48, [TOUCH]: { minHeight: 56 }, px: { xs: 1, sm: 2 } }}>
        <IconButton id="h5-proto-edit-leave" onClick={() => void edit.leave()} sx={{ ml: -0.5 }} {...named(t('Stop editing'))}><Icon name="close" size={22} /></IconButton>
        <Box sx={{ flex: 1, minWidth: 0, mx: 0.5 }}>
          <Typography variant="subtitle1" component="h1" translate="no" noWrap sx={{ fontWeight: 500, lineHeight: 1.3 }}>{title}</Typography>
          <Typography id="h5-proto-edit-state" variant="caption" color={edit.over.length ? 'error.main' : edit.dirty ? 'warning.main' : 'text.secondary'} noWrap component="div">
            {edit.over.length ? t('Too large to save') : edit.dirty ? t('Unsaved changes') : t('Editing')}
          </Typography>
        </Box>
        {phone ? null : (
          <>
            <ToggleButtonGroup id="h5-proto-edit-mode" exclusive size="small" value={edit.mode} aria-label={t('Edit mode')} onChange={(event, value) => { if (value) edit.setMode(value); }} sx={{ mr: 0.5 }}>
              {computer ? null : <ToggleButton id="h5-proto-mode-visual" value="visual" sx={{ px: 1.5, textTransform: 'none', [TOUCH]: { minHeight: 44 } }}>{t('Visual')}</ToggleButton>}
              <ToggleButton id="h5-proto-mode-design" value="design" sx={{ px: 1.5, textTransform: 'none', [TOUCH]: { minHeight: 44 } }}>{t('Design')}</ToggleButton>
              <ToggleButton id="h5-proto-mode-code" value="code" sx={{ px: 1.5, textTransform: 'none', [TOUCH]: { minHeight: 44 } }}>{t('Code')}</ToggleButton>
            </ToggleButtonGroup>
            {edit.mode !== 'code' ? deviceControls : null}
            {layersButton}
            {canvasButton}
          </>
        )}
        <IconButton id="h5-proto-undo" disabled={!edit.draft || !edit.draft.past.length} onClick={() => edit.history('undo')} {...named(t('Undo'))}><Icon name="undo" size={22} /></IconButton>
        <IconButton id="h5-proto-redo" disabled={!edit.draft || !edit.draft.future.length} onClick={() => edit.history('redo')} {...named(t('Redo'))}><Icon name="redo" size={22} /></IconButton>
        <Button id="h5-proto-save" variant="contained" size="small" disabled={!edit.dirty || edit.saving || Boolean(edit.over.length)} onClick={edit.save} sx={{ ml: 0.5, [TOUCH]: { minHeight: 44 } }}>{t('Save')}</Button>
      </Toolbar>
      {phone ? (
        <Tabs id="h5-proto-edit-mode" variant="fullWidth" value={edit.mode} onChange={(event, value) => edit.setMode(value)} aria-label={t('Edit mode')}>
          <Tab id="h5-proto-mode-visual" value="visual" label={t('Visual')} sx={{ textTransform: 'none' }} />
          <Tab id="h5-proto-mode-design" value="design" label={t('Design')} sx={{ textTransform: 'none' }} />
          <Tab id="h5-proto-mode-code" value="code" label={t('Code')} sx={{ textTransform: 'none' }} />
        </Tabs>
      ) : null}
    </AppBar>
  );
}

const BIG = { [TOUCH]: { width: 44, height: 44 } };
// What can be done with the selected element as a whole.
export function ElementActions({ edit }) {
  const about = edit.about;
  return (
    <Box className="h5-proto-element-actions" sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
      <IconButton id="h5-proto-el-parent" disabled={!about || !about.parent} onClick={() => (about.count ? edit.pickMany(edit.now().items.map(item => item.parent).filter(Boolean)) : edit.select(about.parent))} sx={BIG} {...named(t('Select the parent'))}><Icon name="selectParent" size={22} /></IconButton>
      <IconButton id="h5-proto-el-up" disabled={!about || !about.canUp} onClick={() => edit.operate({ op: 'move', delta: -1 })} sx={BIG} {...named(t('Move up'))}><Icon name="chevronUp" size={22} /></IconButton>
      <IconButton id="h5-proto-el-down" disabled={!about || !about.canDown} onClick={() => edit.operate({ op: 'move', delta: 1 })} sx={BIG} {...named(t('Move down'))}><Icon name="chevronDown" size={22} /></IconButton>
      <IconButton id="h5-proto-el-duplicate" disabled={!about || !about.canDuplicate} onClick={() => edit.operate({ op: 'duplicate' })} sx={BIG} {...named(t('Duplicate'))}><Icon name="copy" size={22} /></IconButton>
      <IconButton id="h5-proto-el-delete" disabled={!about || !about.canRemove} onClick={() => edit.operate({ op: 'remove' })} sx={BIG} {...named(t('Delete'))}><Icon name="delete" size={22} /></IconButton>
    </Box>
  );
}

const hex = color => {
  const text = String(color || '').trim();
  if (/^#[0-9a-f]{6}$/i.test(text)) return text;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(text);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  const rgb = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(text);
  return rgb ? `#${rgb.slice(1, 4).map(part => Number(part).toString(16).padStart(2, '0')).join('')}` : '#000000';
};

// A field of one style property. It keeps what was typed while that says what the source says ("12" is written as "12px").
function StyleField({ edit, property, label, computed, color = false }) {
  const value = edit.about.style[property] || '';
  const [text, setText] = useState(value);
  useEffect(() => { setText(previous => (cleanValue(property, previous) === value ? previous : value)); }, [value, property]);
  const change = next => { setText(next); edit.operate({ op: 'style', property, value: next }); };
  const mixed = Boolean(edit.about.mixed && edit.about.mixed.includes(property));
  const unset = edit.about.count ? '' : computed || ''; // several have no one computed value
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
      {color ? (
        <Box component="input" type="color" id={`h5-proto-style-${property}-swatch`} {...named(t(label))} value={hex(value || computed)} onChange={event => change(event.target.value)}
          sx={{ flex: '0 0 auto', width: 44, height: 40, p: 0.25, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'transparent', cursor: 'pointer', [TOUCH]: { height: 44 } }} />
      ) : null}
      <TextField id={`h5-proto-style-${property}`} size="small" fullWidth label={t(label)} value={text} onChange={event => change(event.target.value)}
        placeholder={mixed ? t('Mixed') : unset} slotProps={{ inputLabel: { shrink: true }, htmlInput: { maxLength: 200, autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false } }} />
    </Box>
  );
}

function TextContent({ edit }) {
  const value = edit.about.text;
  const [text, setText] = useState(value);
  useEffect(() => { setText(previous => (previous.trim() === value ? previous : value)); }, [value]);
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
      <TextField id="h5-proto-text" size="small" fullWidth multiline maxRows={5} label={t('Text')} value={text} onChange={event => { setText(event.target.value); edit.operate({ op: 'text', value: event.target.value }); }}
        slotProps={{ inputLabel: { shrink: true } }} />
      {edit.about.leaf ? <Button id="h5-proto-text-inline" size="small" onClick={() => edit.send({ type: 'tagent-proto-edit-inline', eid: edit.eid, active: true })} sx={{ alignSelf: 'flex-start', [TOUCH]: { minHeight: 44 } }}>{t('Type on the screen')}</Button> : null}
    </Box>
  );
}

const ALIGNS = [['left', 'Left'], ['center', 'Center'], ['right', 'Right']];
const WEIGHTS = ['300', '400', '500', '600', '700', '800'];

// The side panel of a computer, and the sheet of a phone.
export function EditPanel({ edit, screenName, sheet = false, onClose = null }) {
  const about = edit.about;
  const computed = edit.computed;
  const align = about ? about.style['text-align'] || '' : '';
  // The properties panel is for a computer with a mouse; the phone's sheet keeps its short list of fields.
  const full = !sheet && document.documentElement.dataset.input !== 'touch';
  return (
    <Box className="h5-proto-editor" sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
      <Box data-sheet-grip={sheet ? '' : undefined} sx={{ display: 'flex', alignItems: 'center', px: 2, pt: 1.5, pb: 0.5, flex: '0 0 auto' }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="h6" component="h2">{t('Style')}</Typography>
          <Typography id="h5-proto-el-label" variant="caption" color="text.secondary" noWrap component="div" sx={{ fontFamily: about ? 'monospace' : 'inherit' }}>{about ? (about.count ? `${keep(about.label)} · ${tf('{1} elements', about.count)}` : keep(about.label)) : keep(screenName)}</Typography>
        </Box>
        {onClose ? <IconButton id="h5-proto-edit-sheet-close" edge="end" onClick={onClose} {...named(t('Close'))}><Icon name="close" size={20} /></IconButton> : null}
      </Box>
      {!about ? (
        <Typography id="h5-proto-el-none" variant="body2" color="text.secondary" sx={{ p: 3, textAlign: 'center' }}>{t('Tap an element on the screen to select it. Tap it again to type in it.')}</Typography>
      ) : full ? (
        <>
          <Box sx={{ flex: '0 0 auto', px: 2, pb: 0.5 }}><ElementActions edit={edit} /></Box>
          <Box key={`${edit.eids.join()}:${about.tag}`} sx={{ flex: '1 1 auto', overflowY: 'auto', minHeight: 0, px: 2, pb: 2 }}>
            <PrototypeProperties edit={edit} content={<Box sx={{ pt: 1 }}><TextContent edit={edit} /></Box>} />
          </Box>
        </>
      ) : (
        <Box key={`${edit.eids.join()}:${about.tag}`} sx={{ flex: '1 1 auto', overflowY: 'auto', minHeight: 0, px: 2, pb: 'max(16px, env(safe-area-inset-bottom))', display: 'flex', flexDirection: 'column', gap: 2 }}>
          {sheet ? null : <ElementActions edit={edit} />}
          <Box sx={{ pt: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
            {about.text !== null ? <TextContent edit={edit} /> : null}
            <StyleField edit={edit} property="color" label="Text color" computed={computed.color} color />
            <StyleField edit={edit} property="background-color" label="Background" computed={computed.backgroundColor} color />
            <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 2 }}>
              <StyleField edit={edit} property="font-size" label="Font size" computed={computed.fontSize} />
              <TextField id="h5-proto-style-font-weight" select size="small" label={t('Font weight')} value={about.style['font-weight'] || ''} onChange={event => edit.operate({ op: 'style', property: 'font-weight', value: event.target.value })} slotProps={{ inputLabel: { shrink: true } }}>
                <option value="">{about.mixed && about.mixed.includes('font-weight') ? t('Mixed') : computed.fontWeight && !about.count ? tf('Default ({1})', computed.fontWeight) : t('Default')}</option>
                {[...new Set([...WEIGHTS, about.style['font-weight']].filter(Boolean))].map(weight => <option key={weight} value={weight}>{weight}</option>)}
              </TextField>
              <StyleField edit={edit} property="padding" label="Padding" computed={computed.padding} />
              <StyleField edit={edit} property="margin" label="Margin" computed={computed.margin} />
              <StyleField edit={edit} property="width" label="Width" computed={computed.width} />
              <StyleField edit={edit} property="height" label="Height" computed={computed.height} />
              <StyleField edit={edit} property="border-radius" label="Corner radius" computed={computed.borderRadius} />
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 0.5 }}>{t('Alignment')}</Typography>
              <ToggleButtonGroup id="h5-proto-align" exclusive fullWidth size="small" value={align} aria-label={t('Alignment')} onChange={(event, value) => edit.operate({ op: 'style', property: 'text-align', value: value || '' })}>
                {ALIGNS.map(([value, label]) => <ToggleButton key={value} value={value} sx={{ textTransform: 'none', [TOUCH]: { minHeight: 44 } }}>{t(label)}</ToggleButton>)}
              </ToggleButtonGroup>
            </Box>
          </Box>
        </Box>
      )}
    </Box>
  );
}
