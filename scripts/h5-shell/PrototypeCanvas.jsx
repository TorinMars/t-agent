import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import { named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { overlay } from './overlay.mjs';
import { DeviceFrame, useSize } from './PrototypeFrame.jsx';
import { srcdocOf } from './prototypes-model.mjs';
import { tf } from './prototype-words.mjs';
import { useHandles } from './PrototypeSelection.jsx';
import { DURATION, EASING, play, running } from './motion.mjs';
import {
  LABEL_GAP, LABEL_HEIGHT, PRESETS, ZOOM_MAX, ZOOM_MIN, ZOOM_STEP, canvasKey, clampView, ensureVisible, fitAll, fitFrame, layoutFrames, liveFrames, panBy, readCanvasMessage,
  screenRectToStage, wheelFactor, zoomAt, zoomCentre,
} from './prototype-canvas.mjs';

// The canvas of a prototype's viewer on a computer ("The canvas" in docs/design/prototype-editing.md): every screen side by side as device frames on one board
// that is zoomed and panned. Every frame but the one being edited is a picture: a sandboxed iframe with no pointer events under a layer of the page, so the
// wheel, a drag and a click belong to the canvas. While editing, the active frame is the live one with the edit bridge, the same iframe the single screen view
// draws (`frameRef`); what it says about the canvas comes in through `apiRef` (the viewer has checked the source of the message).

const PICTURE_DELAY_MS = 400; // the pictures follow the draft after a pause in the typing

function useSettled(value, ms) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
const isField = el => Boolean(el && el.closest && el.closest('input, textarea, select, [contenteditable], [role="textbox"]'));
// A menu, dialog or sheet is open over the viewer (the viewer's own panel does not count).
function coveredByModal() {
  const viewer = document.getElementById('h5-proto-viewer');
  return [...document.querySelectorAll('.MuiModal-root:not(.MuiModal-hidden)')].some(el => !(viewer && el.contains(viewer)));
}

let pictureSeq = 0;
// The key changes with the document: an iframe whose srcdoc is replaced would add an entry to the history that Back walks.
function Picture({ html, css, frame }) {
  const picture = useMemo(() => { pictureSeq += 1; return { key: pictureSeq, srcdoc: srcdocOf({ html, css }) }; }, [html, css]);
  return (
    <iframe key={picture.key} className="h5-proto-board-picture" title="" tabIndex={-1} aria-hidden="true" sandbox="allow-scripts" srcDoc={picture.srcdoc}
      style={{ width: frame.width, height: frame.height, border: 0, display: 'block', background: '#fff', pointerEvents: 'none' }} />
  );
}

const BoardFrame = memo(({ item, screen, html, css, frame, active, live, editing, liveDoc, draw, frameRef, onLoad, onPick, onOpen }) => {
  const edited = editing && active;
  return (
    <Box className="h5-proto-board-frame" data-screen={screen.id} data-active={active ? '' : undefined} data-live={live ? '' : undefined}
      sx={{ position: 'absolute', left: item.x, top: item.y, width: item.width, height: item.height }}>
      <Typography className="h5-proto-board-name" variant="caption" noWrap component="div" color={active ? 'primary.main' : 'text.secondary'}
        sx={{ position: 'absolute', left: 0, bottom: `calc(100% + ${LABEL_GAP}px / var(--h5-cs))`, width: `calc(${item.width}px * var(--h5-cs))`, height: LABEL_HEIGHT, lineHeight: `${LABEL_HEIGHT}px`,
          transform: 'scale(calc(1 / var(--h5-cs)))', transformOrigin: '0 100%', fontWeight: active ? 500 : 400, pointerEvents: 'none' }} translate="no">{screen.name}</Typography>
      <DeviceFrame frame={frame} scale={1} name={screen.name}>
        {!live ? (
          <Box className="h5-proto-board-placeholder" translate="no" sx={{ width: frame.width, height: frame.height, display: 'grid', placeItems: 'center', bgcolor: 'grey.200', color: 'grey.700', fontSize: 32, px: 2, textAlign: 'center', overflow: 'hidden' }}>{screen.name}</Box>
        ) : edited ? (
          // The screen being edited: sandboxed like every screen (no allow-same-origin); it takes the pointer and the keys.
          <iframe key={`live:${screen.id}:${liveDoc.length}:${draw}`} ref={frameRef} className="h5-proto-screen" translate="no" title={screen.name} sandbox="allow-scripts" srcDoc={liveDoc} onLoad={onLoad}
            style={{ width: frame.width, height: frame.height, border: 0, display: 'block', background: '#fff' }} />
        ) : <Picture html={html} css={css} frame={frame} />}
      </DeviceFrame>
      {!edited ? (
        <ButtonBase className="h5-proto-board-hit" translate="no" aria-label={screen.name} aria-pressed={active} disableRipple
          onClick={() => onPick(screen.id)} onDoubleClick={() => onOpen(screen.id)}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); onOpen(screen.id); } }}
          sx={theme => ({ position: 'absolute', inset: 0, borderRadius: `${frame.rounded}px`, cursor: 'default',
            '&:hover, &.Mui-focusVisible': { outline: `calc(2px / var(--h5-cs)) solid ${alpha(theme.palette.primary.main, 0.6)}`, outlineOffset: 'calc(2px / var(--h5-cs))' } })} />
      ) : null}
      {active ? (
        <Box className="h5-proto-board-active" sx={theme => ({ position: 'absolute', inset: 0, borderRadius: `${frame.rounded}px`, pointerEvents: 'none', outline: `calc(2px / var(--h5-cs)) solid ${theme.palette.primary.main}`, outlineOffset: 'calc(2px / var(--h5-cs))' })} />
      ) : null}
    </Box>
  );
});

// `active`: the shown screen's id. `editing`: its frame is live; `liveDoc`, `draw`, `frameRef`, `onLoad` are that frame's. `onActivate(id)` shows a screen,
// `onOpen(id)` leaves the canvas for it (view mode), `onBackground()` is a click beside the frames. `apiRef.current.message(data)` takes what the live
// screen says. `handles`: useProtoEdit's value while the page draws the selection over the active frame (PrototypeSelection.jsx), else null.
export default function PrototypeCanvas({ frame, screens, css, active, editing, handles, liveDoc, draw, frameRef, onLoad, onActivate, onOpen, onBackground, apiRef }) {
  const stageRef = useRef(null);
  const boardRef = useRef(null);
  const size = useSize(stageRef);
  const layout = useMemo(() => layoutFrames(screens.length, frame), [screens.length, frame.outerWidth, frame.outerHeight]); // eslint-disable-line react-hooks/exhaustive-deps
  const activeIndex = screens.findIndex(screen => screen.id === active);
  const [view, setView] = useState(null);
  const [space, setSpace] = useState(false);
  const [panning, setPanning] = useState(false);
  const [menu, setMenu] = useState(null);
  const [jumping, setJumping] = useState(false); // the board eases to a new place: the selection is drawn when it is there
  const fitted = useRef(true); // the view is still "fit all": a resize or a new screen fits again
  const jumpFrom = useRef('');
  const hovered = useRef(false);
  const pan = useRef(null);
  const spaceRef = useRef(false);
  const fromCanvas = useRef(''); // a screen that was picked on the canvas is in sight: the board does not move under the pointer
  const now = useRef({});
  now.current = { view, size, layout, frame, activeIndex, editing };
  const ready = Boolean(view);

  // A move made by a button or a key eases shortly; the wheel and a drag follow the hand.
  const move = useCallback((change, { jump = false, fit = false } = {}) => {
    const board = boardRef.current;
    if (board) {
      if (jump) jumpFrom.current = window.getComputedStyle(board).transform;
      const easing = running(board, 'canvas-jump');
      if (easing) easing.cancel();
    }
    fitted.current = fit;
    setView(current => (current ? change(current, now.current) : current));
  }, []);
  const zoomTo = useCallback(scale => move((current, at) => clampView(zoomCentre(current, at.size, scale), at.layout, at.size), { jump: true }), [move]);
  const run = useCallback(key => {
    if (key === 'fit') move((current, at) => fitAll(at.layout, at.size), { jump: true, fit: true });
    else if (key === 'one') move((current, at) => fitFrame(at.layout, at.activeIndex, at.size), { jump: true });
    else if (key === 'real') zoomTo(1);
    else move((current, at) => clampView(zoomCentre(current, at.size, current.scale * (key === 'in' ? ZOOM_STEP : 1 / ZOOM_STEP)), at.layout, at.size), { jump: true });
  }, [move, zoomTo]);
  const holdSpace = useCallback(down => { spaceRef.current = down; setSpace(down); }, []);

  // Opening fits all; so does another device, and a resize or another number of screens while the view is still the fitted one.
  const shape = useRef('');
  useLayoutEffect(() => {
    if (!size.width || !size.height || !layout.items.length) return;
    const next = `${frame.outerWidth}x${frame.outerHeight}`;
    if (shape.current !== next) { shape.current = next; fitted.current = true; }
    setView(current => (!current || fitted.current ? fitAll(layout, size) : clampView(current, layout, size)));
  }, [size.width, size.height, layout, frame.outerWidth, frame.outerHeight]); // eslint-disable-line react-hooks/exhaustive-deps

  // A screen shown from elsewhere (a chip, undo, a new screen) is brought into sight.
  useEffect(() => {
    if (fromCanvas.current === active) { fromCanvas.current = ''; return; }
    fromCanvas.current = '';
    const at = now.current;
    const item = at.layout.items[at.activeIndex];
    if (!at.view || fitted.current || !item) return;
    const next = ensureVisible(at.view, item, at.size);
    if (next !== at.view) move(() => next, { jump: true });
  }, [active, screens.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const transform = view ? `translate(${Math.round(view.x)}px, ${Math.round(view.y)}px) scale(${view.scale})` : 'none';
  useLayoutEffect(() => {
    const from = jumpFrom.current;
    jumpFrom.current = '';
    const easing = from && boardRef.current ? play(boardRef.current, 'canvas-jump', [{ transform: from }, { transform }], { duration: DURATION.rowMove, easing: EASING.standard }) : null;
    setJumping(Boolean(easing));
    if (easing) { easing.onfinish = () => setJumping(false); }
  }, [transform]);

  const selection = useHandles({ edit: handles, screenId: active, view, item: layout.items[activeIndex], frame, stageRef, hidden: jumping });
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  // The wheel on the stage never scrolls or zooms the browser's page. Ctrl or Cmd (and a trackpad pinch, which says ctrlKey) zooms around the pointer.
  useEffect(() => {
    const stage = stageRef.current;
    const pointOf = event => { const box = stage.getBoundingClientRect(); return { x: event.clientX - box.left, y: event.clientY - box.top }; };
    const wheel = event => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1;
      if (event.ctrlKey || event.metaKey) {
        const point = pointOf(event);
        move((current, at) => clampView(zoomAt(current, point, current.scale * wheelFactor(event.deltaY, event.deltaMode)), at.layout, at.size));
        return;
      }
      let dx = event.deltaX * unit;
      let dy = event.deltaY * unit;
      if (event.shiftKey && !dx) { dx = dy; dy = 0; }
      move((current, at) => panBy(current, -dx, -dy, at.layout, at.size));
    };
    // Safari (and the Mac app's web view) says a pinch with gesture events, not with a wheel.
    let pinched = 1;
    const gestureStart = event => { event.preventDefault(); pinched = now.current.view ? now.current.view.scale : 1; };
    const gestureChange = event => {
      event.preventDefault();
      const point = pointOf(event);
      move((current, at) => clampView(zoomAt(current, point, pinched * event.scale), at.layout, at.size));
    };
    stage.addEventListener('wheel', wheel, { passive: false });
    stage.addEventListener('gesturestart', gestureStart);
    stage.addEventListener('gesturechange', gestureChange);
    return () => {
      stage.removeEventListener('wheel', wheel);
      stage.removeEventListener('gesturestart', gestureStart);
      stage.removeEventListener('gesturechange', gestureChange);
    };
  }, [move]);

  // Space (to drag the board) and the zoom keys; never from a field or the code editor.
  useEffect(() => {
    const down = event => {
      if (event.defaultPrevented || isField(event.target) || coveredByModal()) return;
      if (event.key === ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const focus = document.activeElement;
        // On a button elsewhere in the page Space keeps pressing it, unless the pointer is over the canvas.
        if (!hovered.current && focus && focus !== document.body && !stageRef.current.contains(focus)) return;
        event.preventDefault();
        holdSpace(true);
        return;
      }
      const key = canvasKey(event);
      if (key) { event.preventDefault(); run(key); }
    };
    const up = event => { if (event.key === ' ' && spaceRef.current) { event.preventDefault(); holdSpace(false); } };
    const blur = () => { if (!(document.activeElement instanceof HTMLIFrameElement)) holdSpace(false); };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', blur); };
  }, [run, holdSpace]);

  useEffect(() => {
    if (!apiRef) return undefined;
    apiRef.current = {
      message(data) {
        const said = readCanvasMessage(data);
        if (!said) { selectionRef.current.message(data); return; }
        const at = now.current;
        const item = at.layout.items[at.activeIndex];
        if (!at.editing || !at.view || !item) return;
        if (said.kind === 'space') holdSpace(said.down);
        else if (said.kind === 'key') run(said.key);
        else if (said.kind === 'drag') move((current, then) => panBy(current, said.dx, said.dy, then.layout, then.size));
        else if (said.kind === 'pan') move((current, then) => panBy(current, -said.dx, -said.dy, then.layout, then.size));
        else {
          const point = screenRectToStage({ x: said.x, y: said.y, width: 0, height: 0 }, item, at.frame, at.view);
          move((current, then) => clampView(zoomAt(current, point, current.scale * wheelFactor(said.dy)), then.layout, then.size));
        }
      },
    };
    return () => { apiRef.current = null; };
  }, [apiRef, run, move, holdSpace]);

  const startPan = event => {
    if (!(event.button === 1 || (event.button === 0 && spaceRef.current))) return;
    event.preventDefault();
    event.stopPropagation();
    pan.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* the pointer is gone */ }
    event.currentTarget.focus({ preventScroll: true }); // so the release of Space reaches the page, not the screen that had the keys
    setPanning(true);
  };
  const doPan = event => {
    const last = pan.current;
    if (!last || event.pointerId !== last.id) return;
    const dx = event.clientX - last.x;
    const dy = event.clientY - last.y;
    pan.current = { id: last.id, x: event.clientX, y: event.clientY };
    move((current, at) => panBy(current, dx, dy, at.layout, at.size));
  };
  const endPan = event => { if (pan.current && event.pointerId === pan.current.id) { pan.current = null; setPanning(false); } };

  const actions = useRef({});
  actions.current = { onActivate, onOpen };
  const onPick = useCallback(id => { fromCanvas.current = id; actions.current.onActivate(id); }, []);
  const onEnter = useCallback(id => { if (now.current.editing) { fromCanvas.current = id; actions.current.onActivate(id); } else actions.current.onOpen(id); }, []);
  const loadRef = useRef(onLoad);
  loadRef.current = onLoad;
  const loaded = useCallback(() => loadRef.current(), []);

  const pictureSource = useMemo(() => ({ css, html: new Map(screens.map(screen => [screen.id, screen.html])) }), [screens, css]);
  const pictures = useSettled(pictureSource, PICTURE_DELAY_MS);
  const live = useMemo(() => (view ? liveFrames(layout, view, size, activeIndex) : new Set()), [layout, view, size, activeIndex]);
  const scale = view ? view.scale : 1;
  const percent = `${Math.round(scale * 100)}%`;
  const choose = action => () => { setMenu(null); action(); };
  const item = (id, label, keys, action) => (
    <MenuItem id={id} onClick={choose(action)} sx={{ gap: 3, justifyContent: 'space-between' }}>
      {label}
      {keys ? <Typography variant="caption" color="text.secondary">{keys}</Typography> : null}
    </MenuItem>
  );

  return (
    <Box ref={stageRef} id="h5-proto-canvas-stage" tabIndex={-1} data-editing={editing ? '' : undefined} data-scale={scale.toFixed(3)} data-ready={ready ? '' : undefined}
      onPointerEnter={() => { hovered.current = true; }} onPointerLeave={() => { hovered.current = false; }}
      onPointerDownCapture={event => { startPan(event); selection.stage.down(event); }} onPointerMove={event => { doPan(event); selection.stage.move(event); }}
      onPointerUp={event => { endPan(event); selection.stage.up(event); }} onPointerCancel={event => { endPan(event); selection.stage.up(event); }} onLostPointerCapture={endPan}
      onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
      onClick={event => { if (selection.stage.swallowed()) return; if (event.target === event.currentTarget || event.target === boardRef.current) onBackground(); }}
      sx={{ flex: '1 1 auto', minHeight: 0, position: 'relative', overflow: 'clip', outline: 'none', userSelect: 'none', bgcolor: theme => alpha(theme.palette.common.black, 0.2) }}>
      <Box ref={boardRef} className="h5-proto-board" style={{ transform, '--h5-cs': scale, visibility: ready ? 'visible' : 'hidden' }}
        sx={{ position: 'absolute', left: 0, top: 0, width: layout.width, height: layout.height, transformOrigin: '0 0' }}>
        {screens.map((screen, index) => (
          <BoardFrame key={screen.id} item={layout.items[index]} screen={screen} frame={frame} active={screen.id === active} live={live.has(index)} editing={editing}
            html={pictures.html.has(screen.id) ? pictures.html.get(screen.id) : screen.html} css={pictures.css}
            liveDoc={screen.id === active && editing ? liveDoc : ''} draw={screen.id === active && editing ? draw : 0} frameRef={frameRef} onLoad={loaded} onPick={onPick} onOpen={onEnter} />
        ))}
      </Box>
      {selection.layer}
      {/* While Space is held the whole stage is taken hold of, the live screen included. */}
      {space || panning ? <Box className="h5-proto-pan-layer" sx={{ position: 'absolute', inset: 0, zIndex: 3, cursor: panning ? 'grabbing' : 'grab' }} /> : null}
      <Paper id="h5-proto-zoom" elevation={4} onClick={event => event.stopPropagation()} sx={{ position: 'absolute', right: 16, bottom: 16, zIndex: 4, display: 'flex', alignItems: 'center', backgroundImage: overlay(4) }}>
        <IconButton id="h5-proto-zoom-out" disabled={scale <= ZOOM_MIN} onClick={() => run('out')} {...named(t('Zoom out'))}><Icon name="zoomOut" size={20} /></IconButton>
        <Button id="h5-proto-zoom-level" color="inherit" size="small" aria-haspopup="menu" aria-label={tf('Zoom: {1}', percent)} title={tf('Zoom: {1}', percent)} onClick={event => setMenu(event.currentTarget)} sx={{ minWidth: 64 }}>{percent}</Button>
        <IconButton id="h5-proto-zoom-in" disabled={scale >= ZOOM_MAX} onClick={() => run('in')} {...named(t('Zoom in'))}><Icon name="zoomIn" size={20} /></IconButton>
      </Paper>
      <Menu id="h5-proto-zoom-menu" anchorEl={menu} open={Boolean(menu)} onClose={() => setMenu(null)} anchorOrigin={{ vertical: 'top', horizontal: 'right' }} transformOrigin={{ vertical: 'bottom', horizontal: 'right' }}>
        {item('h5-proto-zoom-fit', t('Fit all'), 'Shift+1', () => run('fit'))}
        {item('h5-proto-zoom-one', t('Fit this screen'), 'Shift+2', () => run('one'))}
        {PRESETS.map(preset => <MenuItem key={preset} id={`h5-proto-zoom-${preset * 100}`} onClick={choose(() => zoomTo(preset))} sx={{ gap: 3, justifyContent: 'space-between' }}>{`${preset * 100}%`}{preset === 1 ? <Typography variant="caption" color="text.secondary">Shift+0</Typography> : null}</MenuItem>)}
      </Menu>
    </Box>
  );
}
