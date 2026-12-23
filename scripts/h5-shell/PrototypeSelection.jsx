import { useCallback, useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import { alpha } from '@mui/material/styles';
import { tf } from './prototype-words.mjs';
import { allBeside } from './prototype-edit-model.mjs';
import { usesArrows } from './prototype-swipe.mjs';
import { screenRectToStage } from './prototype-canvas.mjs';
import {
  HANDLE_CURSORS, HANDLE_PX, KEY_JOIN_MS, SIZE_MAX, SIZE_MIN, SNAP_LIMIT, clipRect, dragSize, gapsBetween, handlePoint, handlesFor, keyAction, readHandleMessage, sizeLabel, snapMove,
  snapResize, snapThreshold, spanOf, unionOf,
} from './prototype-handles.mjs';

// Working on the screen directly ("Working on the screen" in docs/design/prototype-editing.md): the page draws the selection over the active frame of the
// canvas (outline, eight handles, the element's label and its size, the snap guides and the distances), resizes and places the element, and takes its keys.
// The screen only says where things are (lib/prototype-doc.js); every change goes into the page's own source through useProtoEdit (PrototypeEdit.jsx).
// The selection is a list (`edit.eids`, the last one primary; "Several elements" there): one has the handles, several have a dashed box around them all.
// A marquee that starts beside the frames is drawn and followed here; one that starts in the screen is followed by the screen.

const DRAG_SLOP = 2; // monitor px before a press on a handle is a drag
const MARQUEE_SLOP = 4; // and before a press beside the frames is a marquee
const OUTLINE_LIMIT = 50; // past this only the box around all is drawn
// A handle is taken hold of a little outside the box, hardly inside it: a click inside stays the element's.
const hitArea = handle => ({ left: handle.includes('e') ? 0 : -2, right: handle.includes('w') ? 0 : -2, top: handle.includes('s') ? 0 : -2, bottom: handle.includes('n') ? 0 : -2 });
const isField = el => Boolean(el && el.closest && el.closest('input, textarea, select, [contenteditable], [role="textbox"]'));
const coveredByModal = () => {
  const viewer = document.getElementById('h5-proto-viewer');
  return [...document.querySelectorAll('.MuiModal-root:not(.MuiModal-hidden)')].some(el => !(viewer && el.contains(viewer)));
};
const free = about => Boolean(about) && (about.style.position === 'absolute' || about.style.position === 'fixed');
const pixels = value => (/^-?\d+(\.\d+)?px$/.test(value || '') ? parseFloat(value) : null);
const px = value => `${Math.round(value)}px`;
const written = value => px(Math.min(SIZE_MAX, Math.max(SIZE_MIN, value)));
// Sizes and places are worked out with the boxes the screen reports, one frame after the selection changed or the screen was drawn again. A key that
// comes before them waits (it was lost), and so do the keys after it, so that they keep their order; after KEY_WAIT_MS they are given up.
const KEY_WAIT_MS = 2000;
const ORDERED = ['move', 'nudge', 'size'];
const boxed = (shown, state) => Boolean(shown) && shown.eid === state.eid && state.eids.slice(0, SNAP_LIMIT).every(eid => shown.items.some(item => item.eid === eid));
const mustWait = (action, state, shown) => (action.op === 'size' || action.op === 'nudge') && Boolean(state.about) && state.about.tag !== 'body' && !boxed(shown, state);

// `edit`: useProtoEdit's value while the selection is the page's to draw, else null. Returns { message, layer }.
export function useHandles({ edit, screenId, view, item, frame, stageRef, hidden }) {
  const [box, setBox] = useState(null); // what the screen said of the selected element
  const [hover, setHover] = useState(null);
  const [alt, setAlt] = useState(false);
  const [guides, setGuides] = useState([]);
  const [busy, setBusy] = useState(false); // a resize or a move goes on: no distances
  const [marquee, setMarquee] = useState(null); // { rect (screen px) or area (stage px), items }
  const resize = useRef(null);
  const moving = useRef(null);
  const sweep = useRef(null); // a marquee that started beside the frames
  const swallow = useRef(false); // the click that ends it is not a click on the background
  const adding = useRef(false); // Shift was held as that marquee ended
  const waiting = useRef({ keys: [], of: '' }); // keys that wait for the boxes of the selection `of`
  const latest = useRef({});
  latest.current = { edit, screenId, view, box, item, frame };
  const on = Boolean(edit);

  const stopDrag = useCallback(() => {
    resize.current = null;
    moving.current = null;
    sweep.current = null;
    setMarquee(null);
    setGuides([]);
    setBusy(false);
  }, []);
  useEffect(() => { if (!on) { stopDrag(); setBox(null); setHover(null); setAlt(false); } }, [on, stopDrag]);
  useEffect(() => { stopDrag(); setHover(null); }, [screenId, stopDrag]);
  useEffect(() => { waiting.current = { keys: [], of: '' }; }, [on, screenId]);

  // ---- Keys ----
  const run = useCallback(action => {
    const { edit: now, box: shown } = latest.current;
    const state = now.now();
    const about = state.about;
    const join = group => ({ group, within: KEY_JOIN_MS });
    const several = state.eids.length > 1;
    if (action.op === 'all') now.pickMany(allBeside(state.html, state.eid));
    else if (action.op === 'paste') now.paste();
    else if (!about) return;
    else if (action.op === 'copy') now.copy();
    else if (action.op === 'cut') now.cut();
    else if (action.op === 'select' && several) { if (action.to === 'parent') now.pickMany(state.items.map(item => item.parent).filter(Boolean)); }
    else if (action.op === 'select') now.step(action.to);
    else if (several && action.op === 'move') { if (!state.items.some(free)) now.operate({ op: 'move', delta: action.delta, ...join('move') }); } // some placed freely: nothing
    else if (action.op === 'move') now.operate({ op: 'move', delta: action.delta, ...join('move') });
    else if (action.op === 'duplicate') now.operate({ op: 'duplicate', ...join('duplicate') });
    else if (about.tag === 'body' || !shown || shown.eid !== state.eid) return;
    else if (several) {
      // Each one by its own place and size.
      const styles = {};
      for (const one of shown.items) {
        const known = state.items.find(item => item.eid === one.eid);
        if (!known) continue;
        const own = {};
        if (action.op === 'nudge') Object.assign(own, { left: px((pixels(known.style.left) ?? one.left) + action.dx), top: px((pixels(known.style.top) ?? one.top) + action.dy) });
        else {
          if (action.dw) own.width = written((pixels(known.style.width) ?? one.rect.width - one.extra.width) + action.dw);
          if (action.dh) own.height = written((pixels(known.style.height) ?? one.rect.height - one.extra.height) + action.dh);
          if (one.inline) own.display = 'inline-block';
        }
        styles[one.eid] = own;
      }
      now.operateMany({ op: 'styles', styles, ...join(action.op) });
    } else if (action.op === 'nudge') {
      now.restyle({ left: px((pixels(about.style.left) ?? shown.left) + action.dx), top: px((pixels(about.style.top) ?? shown.top) + action.dy) }, join('nudge'));
    } else {
      const styles = {};
      if (action.dw) styles.width = written((pixels(about.style.width) ?? shown.rect.width - shown.extra.width) + action.dw);
      if (action.dh) styles.height = written((pixels(about.style.height) ?? shown.rect.height - shown.extra.height) + action.dh);
      if (shown.inline) styles.display = 'inline-block';
      now.restyle(styles, join('size'));
    }
  }, []);
  // Runs the waiting keys for as far as the boxes allow. A selection the person changed meanwhile drops them.
  const drain = useCallback(() => {
    const queue = waiting.current;
    if (queue.keys.length && (latest.current.edit.now().eids.join() !== queue.of || Date.now() - queue.keys[0].at > KEY_WAIT_MS)) queue.keys = [];
    while (queue.keys.length && !mustWait(queue.keys[0].action, latest.current.edit.now(), latest.current.box)) {
      run(queue.keys.shift().action);
      queue.of = latest.current.edit.now().eids.join();
    }
  }, [run]);
  const act = useCallback(action => {
    drain();
    const queue = waiting.current;
    const state = latest.current.edit.now();
    if (ORDERED.includes(action.op) && (queue.keys.length || mustWait(action, state, latest.current.box))) {
      if (!queue.keys.length) queue.of = state.eids.join();
      queue.keys.push({ action, at: Date.now() });
    } else run(action);
  }, [run, drain]);
  // The action of a key with the selected element, or null when the key is not for it.
  const actionOf = useCallback(event => {
    const at = latest.current.edit;
    const state = at.now();
    if (state.typing) return null;
    const action = keyAction(event, state.items.length > 0 && state.items.every(free));
    if (!action) return null;
    if (action.op === 'paste') return at.clipped() ? action : null; // with nothing kept the key stays the browser's
    return action.op === 'all' || state.about ? action : null;
  }, []);

  useEffect(() => {
    if (!on) return undefined;
    const down = event => {
      if (event.key === 'Alt') { event.preventDefault(); setAlt(true); return; }
      if (event.key === 'Escape' && (resize.current || moving.current)) {
        event.preventDefault();
        event.stopPropagation();
        latest.current.edit.preview({});
        stopDrag();
        return;
      }
      const target = event.target;
      if (event.defaultPrevented || isField(target) || coveredByModal()) return;
      const action = actionOf(event);
      if (!action) return;
      // Enter and Tab keep their work on the page's buttons: they are the selection's only on the canvas itself (and where nothing has the focus). So is
      // Select all.
      const stage = stageRef.current;
      const onCanvas = target === document.body || Boolean(stage && stage.contains(target) && !target.closest('#h5-proto-zoom, .h5-proto-board-hit'));
      if ((action.op === 'select' || action.op === 'all') && !onCanvas) return;
      if (['move', 'nudge', 'size'].includes(action.op) && usesArrows(target)) return;
      // Text the person marked elsewhere on the page copies as usual.
      if (action.op === 'copy' || action.op === 'cut') {
        const marked = window.getSelection();
        if (marked && !marked.isCollapsed && !(stage && stage.contains(marked.anchorNode))) return;
      }
      event.preventDefault();
      event.stopPropagation();
      act(action);
    };
    const up = event => { if (event.key === 'Alt') { event.preventDefault(); setAlt(false); } };
    const blur = () => setAlt(false);
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', blur);
    return () => { window.removeEventListener('keydown', down, true); window.removeEventListener('keyup', up, true); window.removeEventListener('blur', blur); };
  }, [on, act, actionOf, stopDrag, stageRef]);

  // ---- What the active screen says ----
  // Where a dragged, freely placed element lies; `move.items` when several go together: { eid: styles }.
  const place = useCallback((move, said) => {
    const at = latest.current;
    let dx = said.dx;
    let dy = said.dy;
    let lines = [];
    if (!said.alt) {
      const snapped = snapMove({ ...move.rect, x: move.rect.x + dx, y: move.rect.y + dy }, move.rects, snapThreshold(at.view.scale));
      dx += snapped.dx;
      dy += snapped.dy;
      lines = snapped.guides;
    }
    setGuides(lines);
    if (move.items) return Object.fromEntries(move.items.map(one => [one.eid, { left: px(one.left + dx), top: px(one.top + dy) }]));
    return { left: px(move.left + dx), top: px(move.top + dy) };
  }, []);
  // Only numbers of the page's own source count; with Shift they are added.
  const takeMarquee = useCallback((items, add) => {
    setMarquee(null);
    latest.current.edit.pickMany(items.map(one => one.eid), { add });
  }, []);
  const message = useCallback(data => {
    const said = readHandleMessage(data);
    const at = latest.current;
    if (!said || !at.edit) return;
    const state = at.edit.now();
    if (said.kind === 'nav') { const action = actionOf(said); if (action) act(action); return; }
    if (said.kind === 'hover') { setHover(said); setAlt(said.alt); return; }
    if (said.kind === 'marquee') {
      if (said.phase === 'end') takeMarquee(said.items, said.shift);
      else setMarquee(said.phase === 'move' && said.rect ? { rect: said.rect, items: said.items } : null);
      return;
    }
    if (said.kind === 'picked') {
      if (sweep.current && !said.end) setMarquee(previous => (previous ? { ...previous, items: said.items } : previous));
      else if (said.end && sweep.current === null) takeMarquee(said.items, adding.current);
      return;
    }
    // Only for what is selected: the box and the candidates speak of the primary element, a drag may take hold of any of them.
    if (!said.eid || (said.kind === 'move' ? !state.eids.includes(said.eid) : said.eid !== state.eid)) return;
    if (said.kind === 'box') {
      const next = { ...said, screen: at.screenId };
      latest.current.box = next; // the waiting keys run now, before the page is drawn again
      setBox(next);
      drain();
    }
    else if (said.kind === 'snap') { if (resize.current) resize.current.rects = said.rects; }
    else if (said.phase === 'start') {
      if (!said.rect) return;
      const several = state.eids.length > 1 && at.box ? at.box.items.filter(one => state.eids.includes(one.eid)) : null;
      moving.current = { eid: said.eid, rect: several ? unionOf(several.map(one => one.rect)) : said.rect, rects: said.rects, left: said.left, top: said.top, items: several };
      setBusy(true);
    } else if (moving.current && moving.current.eid === said.eid) {
      const move = moving.current;
      if (said.phase === 'move') {
        if (move.items) at.edit.previewMany(place(move, said)); else at.edit.preview(place(move, said));
      } else {
        if (said.phase !== 'end') { if (move.items) at.edit.previewMany(); else at.edit.preview({}); }
        else if (move.items) at.edit.operateMany({ op: 'styles', styles: place(move, said) });
        else at.edit.restyle(place(move, said));
        stopDrag();
      }
    }
  }, [act, actionOf, drain, place, stopDrag, takeMarquee]);

  // ---- The marquee from beside the frames: it takes what it reaches of the active screen. These go on the stage.
  const onStage = event => { const bounds = stageRef.current.getBoundingClientRect(); return { x: event.clientX - bounds.left, y: event.clientY - bounds.top }; };
  // The part of the marquee on the screen, in its px, or null.
  const onScreenRect = area => {
    const at = latest.current;
    const shown = at.view && at.item ? clipRect(area, screenRectToStage({ x: 0, y: 0, width: at.frame.width, height: at.frame.height }, at.item, at.frame, at.view)) : null;
    if (!shown) return null;
    const origin = screenRectToStage({ x: 0, y: 0, width: 0, height: 0 }, at.item, at.frame, at.view);
    return [(shown.x - origin.x) / at.view.scale, (shown.y - origin.y) / at.view.scale, shown.width / at.view.scale, shown.height / at.view.scale];
  };
  const stage = {
    down(event) {
      swallow.current = false;
      if (!edit || event.button !== 0 || event.defaultPrevented) return;
      if (event.target !== event.currentTarget && !event.target.classList.contains('h5-proto-board')) return; // beside the frames only
      sweep.current = { id: event.pointerId, from: onStage(event), on: false };
    },
    move(event) {
      const drag = sweep.current;
      if (!drag || event.pointerId !== drag.id) return;
      const point = onStage(event);
      if (!drag.on) {
        if (Math.abs(point.x - drag.from.x) <= MARQUEE_SLOP && Math.abs(point.y - drag.from.y) <= MARQUEE_SLOP) return;
        drag.on = true;
        try { stageRef.current.setPointerCapture(drag.id); } catch { /* the pointer is gone */ }
        stageRef.current.focus({ preventScroll: true });
      }
      drag.area = spanOf(drag.from, point);
      const rect = onScreenRect(drag.area);
      setMarquee(previous => ({ area: drag.area, items: rect && previous ? previous.items : [] }));
      if (rect) edit.send({ type: 'tagent-proto-edit-marquee', rect });
    },
    up(event) {
      const drag = sweep.current;
      if (!drag || event.pointerId !== drag.id) return;
      sweep.current = null;
      if (!drag.on) return;
      swallow.current = true;
      adding.current = event.shiftKey;
      const rect = event.type === 'pointerup' ? onScreenRect(drag.area) : null;
      if (rect) { setMarquee({ area: drag.area, items: [] }); edit.send({ type: 'tagent-proto-edit-marquee', rect, end: true }); }
      else { setMarquee(null); if (event.type === 'pointerup' && !event.shiftKey) edit.select(0); }
    },
    // True when a click on the stage is the end of a marquee.
    swallowed() { const was = swallow.current; swallow.current = false; return was; },
  };

  // ---- The handles ----
  const handleDown = handle => event => {
    if (event.button !== 0 || edit.eids.length > 1) return;
    const state = edit.now();
    if (!box || box.eid !== state.eid || !state.about) return;
    event.preventDefault();
    event.stopPropagation();
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* the pointer is gone */ }
    if (stageRef.current) stageRef.current.focus({ preventScroll: true }); // so Escape reaches the page, not the screen that had the keys
    resize.current = {
      id: event.pointerId, handle, x: event.clientX, y: event.clientY, box, moved: false, rects: [], styles: null,
      free: free(state.about), left: pixels(state.about.style.left) ?? box.left, top: pixels(state.about.style.top) ?? box.top,
    };
    edit.send({ type: 'tagent-proto-edit-candidates', eid: state.eid });
  };
  const handleMove = event => {
    const drag = resize.current;
    if (!drag || event.pointerId !== drag.id) return;
    const mx = event.clientX - drag.x;
    const my = event.clientY - drag.y;
    if (!drag.moved && Math.abs(mx) < DRAG_SLOP && Math.abs(my) < DRAG_SLOP) return;
    if (!drag.moved) { drag.moved = true; setBusy(true); }
    const { rect, extra, inline } = drag.box;
    const ratio = event.shiftKey && drag.handle.length === 2;
    let wanted = dragSize(rect, drag.handle, mx / view.scale, my / view.scale, { ratio });
    let lines = [];
    if (!event.altKey) ({ size: wanted, guides: lines } = snapResize(rect, drag.handle, wanted, drag.rects, snapThreshold(view.scale), { free: drag.free, ratio }));
    const styles = {};
    if (wanted.width !== undefined) styles.width = written(wanted.width - extra.width);
    if (wanted.height !== undefined) styles.height = written(wanted.height - extra.height);
    // A freely placed element keeps its far edge when the west or north one is dragged.
    if (drag.free && drag.handle.includes('w')) styles.left = px(drag.left + rect.width - wanted.width);
    if (drag.free && drag.handle.includes('n')) styles.top = px(drag.top + rect.height - wanted.height);
    if (inline) styles.display = 'inline-block';
    drag.styles = styles;
    setGuides(lines);
    edit.preview(styles);
  };
  const handleUp = event => {
    const drag = resize.current;
    if (!drag || event.pointerId !== drag.id) return;
    if (drag.moved && drag.styles) edit.restyle(drag.styles);
    stopDrag();
  };
  const handleCancel = () => { if (resize.current) { if (resize.current.moved) edit.preview({}); stopDrag(); } };
  // Back to automatic.
  const handleReset = handle => event => {
    event.stopPropagation();
    edit.restyle({ ...(/[ew]/.test(handle) ? { width: '' } : {}), ...(/[ns]/.test(handle) ? { height: '' } : {}) });
  };

  let layer = null;
  const about = edit && edit.about;
  if (edit && !hidden && view && item && (edit.eids.length || marquee)) {
    const toStage = rect => screenRectToStage(rect, item, frame, view);
    const area = toStage({ x: 0, y: 0, width: frame.width, height: frame.height });
    const at = point => ({ x: point.x * view.scale + area.x, y: point.y * view.scale + area.y });
    const several = edit.eids.length > 1;
    const current = about && box && box.eid === edit.eid && box.screen === screenId ? box : null;
    const chosen = current && several ? current.items.filter(one => edit.eids.includes(one.eid) && (one.rect.width || one.rect.height)) : []; // (a hidden element has no box)
    const union = current ? (several ? (chosen.length ? unionOf(chosen.map(one => one.rect)) : null) : current.rect) : null;
    const shown = union && (union.width || union.height) ? clipRect(toStage(union), area) : null; // a hidden element has no box
    const target = hover && hover.eid && !edit.eids.includes(hover.eid) && hover.rect ? hover.rect : current && current.parent;
    const gaps = union && alt && !busy && !marquee ? gapsBetween(union, target) : [];
    const sized = rect => ({ left: rect.x, top: rect.y, width: `${rect.width}px`, height: `${rect.height}px` });
    const line = (from, to, extra) => ({ position: 'absolute', left: Math.round(Math.min(from.x, to.x)), top: Math.round(Math.min(from.y, to.y)), width: `${Math.max(1, Math.round(Math.abs(to.x - from.x)))}px`, height: `${Math.max(1, Math.round(Math.abs(to.y - from.y)))}px`, bgcolor: 'error.main', ...extra });
    const tag = { position: 'absolute', px: 0.5, typography: 'caption', lineHeight: '16px', borderRadius: 0.5, whiteSpace: 'nowrap', color: 'common.white' };
    const thin = rect => ({ position: 'absolute', ...sized(rect), boxSizing: 'border-box', border: 1, borderColor: 'primary.main' });
    const outlines = list => list.map(one => { const part = clipRect(toStage(one.rect), area); return part ? <Box key={one.eid} className="h5-proto-select-item" data-eid={one.eid} sx={thin(part)} /> : null; });
    layer = (
      <Box className="h5-proto-selection" data-eid={edit.eid} data-count={edit.eids.length} sx={{ position: 'absolute', inset: 0, zIndex: 2, pointerEvents: 'none', overflow: 'hidden' }}>
        {chosen.length <= OUTLINE_LIMIT && !marquee ? outlines(chosen) : null}
        {shown ? (
          <>
            <Box className={several ? 'h5-proto-select-all' : 'h5-proto-select-box'} sx={{ ...thin(shown), ...(several ? { borderStyle: 'dashed' } : {}) }} />
            {several ? null : <Box className="h5-proto-select-label" translate="no" sx={{ ...tag, left: shown.x, top: shown.y >= 24 ? shown.y - 20 : shown.y + 4, maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis', bgcolor: 'primary.main', color: 'primary.contrastText' }}>{about.label}</Box>}
            {/* While distances show, their numbers have the room. */}
            {gaps.length ? null : (
              <Box className="h5-proto-select-size" sx={{ ...tag, left: shown.x + shown.width / 2, top: shown.y + shown.height + 8, transform: 'translateX(-50%)', bgcolor: 'primary.main', color: 'primary.contrastText' }}>
                {several ? `${tf('{1} elements', edit.eids.length)} · ${sizeLabel(union)}` : sizeLabel(union)}
              </Box>
            )}
            {!several && about.tag !== 'body' ? handlesFor(shown).filter(handle => [...handle].every(edge => shown.edges[edge])).map(handle => {
              const point = handlePoint(shown, handle);
              return (
                <Box key={handle} className="h5-proto-handle" data-handle={handle} aria-hidden="true" onPointerDown={handleDown(handle)} onPointerMove={handleMove} onPointerUp={handleUp} onPointerCancel={handleCancel}
                  onDoubleClick={handleReset(handle)} onClick={event => event.stopPropagation()}
                  sx={{ position: 'absolute', left: point.x - HANDLE_PX / 2, top: point.y - HANDLE_PX / 2, width: HANDLE_PX, height: HANDLE_PX, boxSizing: 'border-box', bgcolor: 'common.white', border: 1, borderColor: 'primary.main',
                    pointerEvents: 'auto', cursor: HANDLE_CURSORS[handle], touchAction: 'none', '&::after': { content: '""', position: 'absolute', ...hitArea(handle) } }} />
              );
            }) : null}
          </>
        ) : null}
        {marquee ? (
          <>
            {outlines(marquee.items.slice(0, OUTLINE_LIMIT))}
            <Box className="h5-proto-marquee" sx={theme => ({ ...thin(marquee.area || toStage(marquee.rect)), bgcolor: alpha(theme.palette.primary.main, 0.12) })} />
          </>
        ) : null}
        {guides.map(guide => (
          <Box key={`${guide.axis}${guide.at}`} className="h5-proto-guide" data-axis={guide.axis}
            sx={line(at(guide.axis === 'x' ? { x: guide.at, y: guide.from } : { x: guide.from, y: guide.at }), at(guide.axis === 'x' ? { x: guide.at, y: guide.to } : { x: guide.to, y: guide.at }))} />
        ))}
        {gaps.map(gap => {
          const from = at({ x: gap.x1, y: gap.y1 });
          const to = at({ x: gap.x2, y: gap.y2 });
          return (
            <Box key={`${gap.x1}:${gap.y1}:${gap.x2}:${gap.y2}`}>
              <Box className="h5-proto-gap" sx={line(from, to)} />
              <Box className="h5-proto-gap-value" sx={{ ...tag, left: (from.x + to.x) / 2, top: (from.y + to.y) / 2, transform: 'translate(-50%, -50%)', bgcolor: 'error.main', color: 'error.contrastText' }}>{gap.value}</Box>
            </Box>
          );
        })}
      </Box>
    );
  }
  return { message, layer, stage };
}
