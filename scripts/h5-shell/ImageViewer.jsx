import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import { named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { counterText, createTapCloser, stepIndex, swipeAction } from './viewer-nav.mjs';
import { FIT, actualScale, clampFree, clampView, detailScale, maxScale, pinch, stepScale, zoomAt, zoomPercent } from './zoom.mjs';
import { REDUCED } from './motion.mjs';
import { releaseSheet, velocityOf } from './sheet-drag.mjs';
import { claimPull, pullFade, viewOfTransform } from './drag-model.mjs';
import { screenDialog } from './screen-dialog.mjs';

const PAD = 16; // px around a diagram at fit size
const TAP_MOVE = 10; // px a finger may move and still tap
const TAP_TIME = 350; // ms: the longest tap, and the longest gap between the two taps of a double tap
const DOUBLE_DISTANCE = 40; // px between the two taps of a double tap
const HINT_TIME = 2500; // ms the chevrons show on a touch screen after the viewer opens or the item changes
const PAN_STEP = 0.15; // an arrow key pans a zoomed view by this part of the stage

const BAR_BUTTON = { width: 44, height: 44, color: 'common.white', borderRadius: '22px', '&.Mui-disabled': { color: 'rgba(255, 255, 255, .35)' } };
const BAR_TEXT = { ...BAR_BUTTON, typography: 'button', textTransform: 'none', letterSpacing: 0, lineHeight: 1, fontVariantNumeric: 'tabular-nums' }; // text labels sized like the icons

// The natural width of `item.natural` (a number, or { w } / { width }), or 0.
const naturalWidth = natural => (typeof natural === 'number' ? natural : (natural && (natural.w || natural.width)) || 0);

// The full-screen viewer of a picture or a diagram of the design document sheet (Design.jsx). `items` is the list of the pictures and diagrams of the document
// (document order) and `index` the one shown; `onIndex(i)` steps to another. With more than one, the top bar shows "3 / 7", a swipe left or right at the fit size,
// the Left and Right keys at the fit size, and the chevrons at the edges step through them (they stop at the ends); each opens at fit. A pull down at the fit
// size moves the picture with the finger (the black behind it and the buttons fade as it goes) and closes past a distance or on a quick flick, else the
// picture springs back; a finger that lands while a zoom or the spring is still moving takes it over where it is, with no jump ("The image viewer" in
// docs/design/page-files-and-settings.md). Each item is { kind: 'img', src, alt, natural, download, name }
// or { kind: 'svg', svg } (a clone of a rendered mermaid diagram: vector, so it stays sharp at any zoom). `natural` (optional) is the picture's natural
// width (or { w, h }) until the picture has loaded; `download` (optional, a URL: a file, not a picture of a Markdown document) adds a Download button,
// `name` its file name. A bottom toolbar has Zoom out, the zoom in percent (of the actual pixels when known, else of the fit size; a tap fits), Zoom in,
// 1:1 (actual pixels) and Download; keys: + or = zoom in, - zoom out, 0 fit, 1 actual size, the arrows pan. The largest zoom is 8x the fit size or 4x
// the actual pixels, whichever is larger (zoom.mjs maxScale). Zoom and pan are done here with pointer events
// and a CSS transform, never by the browser (the Home Screen app may not allow page zoom): two fingers pinch and move, one finger pans a zoomed view,
// a double tap (or double click) switches between fit and detail, the wheel or a trackpad pinch zooms at the pointer, a mouse drags. A tap on the black
// background closes it while it is not zoomed; so do the close button, Escape and the back button (it is a MUI modal: back.mjs sees it).
export function ImageViewer({ items, index = 0, onIndex, onClose }) {
  const open = Boolean(items && items.length);
  const last = useRef({ items: null, index: 0 }); // what is shown while the viewer goes up
  if (open) last.current = { items, index };
  const shownItems = open ? items : last.current.items;
  const shownIndex = open ? index : last.current.index;
  const count = shownItems ? shownItems.length : 0;
  const item = count ? shownItems[Math.min(shownIndex, count - 1)] : null;
  const [hint, setHint] = useState(false); // touch: the chevrons are shown for a moment
  const [stage, setStage] = useState(null);
  const content = useRef(null);
  const [view, setView] = useState(FIT);
  const viewRef = useRef(FIT);
  const [svgFit, setSvgFit] = useState(null); // the fit size of a diagram: { w, h }
  const gesture = useRef({ pointers: new Map(), pinch: null, tap: null, lastTap: null, multi: false, swipe: null, pull: null });
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const closer = useRef(null);
  if (!closer.current) closer.current = createTapCloser({ delay: TAP_TIME, onClose: () => closeRef.current() });
  const [size, setSize] = useState({ natural: 0, shown: 0 }); // a picture: its natural width and its width at fit
  const [smooth, setSmooth] = useState(false); // a button or key zoom animates; a gesture follows the fingers at once
  const natural = size.natural || (item && item.kind === 'img' ? naturalWidth(item.natural) : 0);
  const actual = item && item.kind === 'img' ? actualScale(natural, size.shown) : null;
  const max = item && item.kind === 'img' ? maxScale(natural, size.shown) : maxScale(0, 0);
  const limits = useRef({ actual, max });
  limits.current = { actual, max };

  const sizes = () => {
    const box = content.current;
    return { content: { w: box ? box.offsetWidth : 0, h: box ? box.offsetHeight : 0 }, stage: { w: stage ? stage.clientWidth : 0, h: stage ? stage.clientHeight : 0 } };
  };
  // `free`: a finger gesture moves the canvas freely (clampFree), at any scale; the rest keeps the content over the stage (clampView) and fit means centred.
  const apply = (next, free = false) => {
    const { content: c, stage: st } = sizes();
    const v = free ? clampFree(next, c, st, limits.current.max) : next.s <= 1.001 ? FIT : clampView(next, c, st, limits.current.max);
    viewRef.current = v;
    setView(v);
  };
  const point = event => { // px from the centre of the stage
    const r = stage.getBoundingClientRect();
    return { x: event.clientX - r.left - r.width / 2, y: event.clientY - r.top - r.height / 2 };
  };

  useEffect(() => { closer.current.cancel(); if (!open) return; viewRef.current = FIT; setView(FIT); setSize({ natural: 0, shown: 0 }); setSmooth(false); gesture.current = { pointers: new Map(), pinch: null, tap: null, lastTap: null, multi: false, swipe: null, pull: null }; }, [item, open]);
  useEffect(() => () => closer.current.cancel(), []);
  // On a touch screen the chevrons show for a moment after the viewer opens and after each step (a pointer device shows them faintly all the time, in CSS).
  useEffect(() => {
    if (!item || count < 2) { setHint(false); return undefined; }
    setHint(true);
    const timer = setTimeout(() => setHint(false), HINT_TIME);
    return () => clearTimeout(timer);
  }, [item, count]);
  const step = direction => {
    const next = stepIndex(index, direction, count);
    if (next !== index && onIndex) onIndex(next);
  };

  // A picture: its natural width and its width at fit (the layout width, not changed by the transform), read when it loads and on resize.
  const measure = () => {
    const box = content.current;
    if (!item || item.kind !== 'img' || !box) return;
    const next = { natural: box.naturalWidth || 0, shown: box.offsetWidth || 0 };
    setSize(old => (old.natural === next.natural && old.shown === next.shown ? old : next));
  };
  useEffect(() => {
    if (!item || item.kind !== 'img' || !stage) return undefined;
    if (content.current && content.current.complete) measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [item, stage]);

  // A diagram: its clone is put in as a node (not as HTML text) and sized to fit the stage, keeping its aspect ratio.
  useLayoutEffect(() => {
    if (!item || item.kind !== 'svg' || !stage || !content.current) { setSvgFit(null); return undefined; }
    const box = content.current;
    const svg = item.svg.cloneNode(true);
    const vb = svg.viewBox && svg.viewBox.baseVal;
    const ratio = vb && vb.width && vb.height ? vb.width / vb.height : (item.ratio || 1);
    svg.removeAttribute('style'); // mermaid sets a fixed max-width
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');
    svg.style.display = 'block';
    box.replaceChildren(svg);
    const fit = () => {
      const w = Math.max(1, stage.clientWidth - 2 * PAD);
      const h = Math.max(1, stage.clientHeight - 2 * PAD);
      const width = Math.min(w, h * ratio);
      setSvgFit({ w: width, h: width / ratio });
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [item, stage]);

  // The wheel (and a trackpad pinch, which arrives as a wheel with ctrlKey) zooms at the pointer; it must not scroll or zoom the page.
  useEffect(() => {
    if (!stage) return undefined;
    const onWheel = event => {
      event.preventDefault();
      setSmooth(false);
      const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002));
      apply(zoomAt(viewRef.current, viewRef.current.s * factor, point(event), limits.current.max));
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  });

  const toggle = at => {
    const v = viewRef.current;
    if (v.s > 1.01) { apply(FIT); return; }
    const box = content.current;
    const target = item && item.kind === 'img' && box ? detailScale(box.naturalWidth, box.offsetWidth, limits.current.max) : 2;
    apply(zoomAt(v, target, at, limits.current.max));
  };

  // The toolbar and the keys: zoom at the centre of the stage, animated.
  const zoomTo = s => { setSmooth(true); apply(zoomAt(viewRef.current, s, { x: 0, y: 0 }, limits.current.max)); };
  const zoomStep = direction => zoomTo(stepScale(viewRef.current.s, direction, limits.current.actual, limits.current.max));
  const fit = () => { setSmooth(true); apply(FIT); };
  const actualSize = () => { if (limits.current.actual) zoomTo(Math.max(1, limits.current.actual)); };
  const pan = (dx, dy) => {
    if (viewRef.current.s <= 1.001 || !stage) return;
    setSmooth(true);
    apply({ ...viewRef.current, x: viewRef.current.x + dx * stage.clientWidth * PAN_STEP, y: viewRef.current.y + dy * stage.clientHeight * PAN_STEP });
  };
  useEffect(() => {
    if (!open) return undefined;
    const onKey = event => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target && target.closest && target.closest('input, textarea, select, [contenteditable="true"]')) return;
      const act = {
        '+': () => zoomStep(1), '=': () => zoomStep(1), '-': () => zoomStep(-1), _: () => zoomStep(-1), 0: fit, 1: actualSize,
        ArrowLeft: () => (viewRef.current.s > 1.001 ? pan(1, 0) : step(-1)), ArrowRight: () => (viewRef.current.s > 1.001 ? pan(-1, 0) : step(1)), ArrowUp: () => pan(0, 1), ArrowDown: () => pan(0, -1), // the arrow shows more on that side
      }[event.key];
      if (!act) return;
      event.preventDefault();
      act();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const onPointerDown = event => {
    if (event.target.closest && event.target.closest('button, a')) return;
    closer.current.cancel(); // another touch within the double-tap time: the pending close is off (a second tap zooms)
    // A zoom or a spring back is still moving (the state holds where it is going): the finger takes it over where it is, not where it was going.
    if (content.current) {
      const live = viewOfTransform(getComputedStyle(content.current).transform);
      const to = viewRef.current;
      if (Math.abs(live.s - to.s) > 0.001 || Math.abs(live.x - to.x) > 0.5 || Math.abs(live.y - to.y) > 0.5) { viewRef.current = live; setView(live); }
    }
    setSmooth(false);
    const g = gesture.current;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* a synthetic pointer */ }
    g.pointers.set(event.pointerId, point(event));
    if (g.pointers.size === 1) {
      g.multi = false;
      g.pull = null;
      g.swipe = { start: point(event), t: performance.now(), from: viewRef.current.s, base: { x: viewRef.current.x, y: viewRef.current.y }, pulled: null };
      g.tap = { id: event.pointerId, start: point(event), t: performance.now(), onContent: Boolean(content.current && content.current.contains(event.target)), from: viewRef.current };
    } else {
      g.multi = true;
      g.tap = null;
      g.swipe = null;
      g.pull = null;
      const [a, b] = [...g.pointers.values()];
      g.pinch = { start: viewRef.current, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, distance: Math.hypot(a.x - b.x, a.y - b.y) };
    }
  };
  const onPointerMove = event => {
    const g = gesture.current;
    if (!g.pointers.has(event.pointerId)) return;
    const p = point(event);
    const previous = g.pointers.get(event.pointerId);
    g.pointers.set(event.pointerId, p);
    if (g.pointers.size >= 2 && g.pinch) {
      const [a, b] = [...g.pointers.values()];
      apply(pinch(g.pinch.start, g.pinch.mid, g.pinch.distance, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, Math.hypot(a.x - b.x, a.y - b.y), limits.current.max), true); // two fingers: zoom and move the canvas
      return;
    }
    if (g.tap && Math.hypot(p.x - g.tap.start.x, p.y - g.tap.start.y) > TAP_MOVE) g.tap = null;
    // One finger at the fit size: a pull down moves the picture with it (a sideways swipe stays the step to the next picture, decided at the let-go).
    if (event.pointerType !== 'mouse' && g.swipe && !g.multi && g.pointers.size === 1 && (g.pull || g.swipe.from <= 1.001) && (g.pull || viewRef.current.s <= 1.001)) {
      const dx = p.x - g.swipe.start.x;
      const dy = p.y - g.swipe.start.y;
      if (!g.pull) {
        const caught = g.swipe.base.y > 0.5; // a picture that was still on its way back: either vertical direction is the pull
        const claim = g.swipe.pulled === 'native' ? 'native' : claimPull({ dx, dy: caught ? Math.abs(dy) : dy });
        if (claim === 'native') g.swipe.pulled = 'native';
        else if (claim === 'pull') g.pull = { samples: [] };
      }
      if (g.pull) {
        const y = Math.max(0, g.swipe.base.y + dy);
        g.pull.samples.push({ t: event.timeStamp || performance.now(), offset: y });
        if (g.pull.samples.length > 12) g.pull.samples.shift();
        apply({ s: 1, x: g.swipe.base.x + dx, y }, true);
        return;
      }
    }
    if (!g.tap && (viewRef.current.s > 1.001 || g.multi)) apply({ ...viewRef.current, x: viewRef.current.x + p.x - previous.x, y: viewRef.current.y + p.y - previous.y }, true);
  };
  const onPointerUp = event => {
    const g = gesture.current;
    if (!g.pointers.has(event.pointerId)) return;
    g.pointers.delete(event.pointerId);
    if (g.pointers.size < 2) g.pinch = null;
    if (g.pull && !g.pointers.size) { // a pull down that the finger has let go: close past the distance or on a quick flick, else back to the centre
      const pull = g.pull;
      g.pull = null;
      g.swipe = null;
      g.tap = null;
      const stageHeight = stage ? stage.clientHeight : 0;
      const velocity = velocityOf(pull.samples, event.timeStamp || performance.now());
      if (event.type === 'pointerup' && releaseSheet({ offset: viewRef.current.y, size: stageHeight, velocity }) === 'close') { onClose(); return; }
      setSmooth(true);
      apply(FIT);
      return;
    }
    if (!g.pointers.size && viewRef.current.s <= 1.001 && (viewRef.current.x || viewRef.current.y)) { setSmooth(true); apply(FIT); } // let go at the fit size: back to the centre
    if (g.pointers.size === 1) { // one finger left after a pinch: it pans from where it is
      g.tap = null;
      return;
    }
    const swipe = g.swipe;
    g.swipe = null;
    if (event.type === 'pointerup' && !g.pointers.size && !g.multi && swipe && swipe.from <= 1.001 && viewRef.current.s <= 1.001) { // at the fit size one finger swipes
      const end = point(event);
      const action = swipeAction(end.x - swipe.start.x, end.y - swipe.start.y, performance.now() - swipe.t);
      if (action === 'next') { g.tap = null; step(1); return; }
      if (action === 'previous') { g.tap = null; step(-1); return; }
      if (action === 'close') { g.tap = null; onClose(); return; }
    }
    const tap = g.tap;
    g.tap = null;
    if (event.type !== 'pointerup' || g.multi || !tap || tap.id !== event.pointerId || performance.now() - tap.t > TAP_TIME) return;
    const now = performance.now();
    const last = g.lastTap;
    if (last && tap.t - last.t < TAP_TIME && Math.hypot(tap.start.x - last.x, tap.start.y - last.y) < DOUBLE_DISTANCE) {
      g.lastTap = null;
      toggle(tap.start);
      return;
    }
    g.lastTap = { t: now, x: tap.start.x, y: tap.start.y };
    if (!tap.onContent && tap.from.s <= 1.001) closer.current.schedule(); // a double tap here zooms: the close waits for the double-tap time
  };

  const transform = `translate(${view.x}px, ${view.y}px) scale(${view.s})`;
  const shared = { id: 'h5-viewer-content', 'data-scale': view.s.toFixed(3), draggable: false, className: smooth ? 'h5-viewer-smooth' : undefined };
  const percent = zoomPercent(view.s, actual);
  // The pull down fades the black behind the picture and the buttons with how far the picture has gone (opacity only; it springs back with the picture).
  const fade = view.s <= 1.001 ? pullFade(view.y, stage ? stage.clientHeight : 0) : 0;
  const fading = { opacity: 1 - fade, transition: smooth ? 'opacity .2s ease-out' : 'none' };
  return (
    <Dialog
      {...screenDialog(true)} open={open} onClose={onClose} disableScrollLock aria-label={t('Image viewer')}
      slotProps={{ paper: { id: 'h5-viewer', sx: { bgcolor: 'transparent', backgroundImage: 'none', overflow: 'hidden' } } }}
    >
      {/* The black of the viewer is a layer of its own, so a pull down can fade it (opacity) and show the page behind. */}
      <Box className="h5-viewer-shade" aria-hidden="true" style={fading} sx={{ position: 'absolute', inset: 0, bgcolor: 'common.black', pointerEvents: 'none', [REDUCED]: { transition: 'none !important' } }} />
      {item ? (
        <Box
          ref={setStage} className="h5-viewer-stage"
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
          onDragStart={event => event.preventDefault()}
          sx={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', cursor: view.s > 1.001 ? 'grab' : 'zoom-in', overscrollBehavior: 'none', '& .h5-viewer-smooth': { transition: 'transform .2s ease-out' }, [REDUCED]: { '& .h5-viewer-smooth': { transition: 'none' } } }}
        >
          {item.kind === 'img' ? (
            <img ref={content} src={item.src} alt={item.alt || ''} {...shared} onLoad={measure} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', transform, transformOrigin: 'center', display: 'block' }} />
          ) : (
            <Box ref={content} {...shared} className={`h5-viewer-svg${smooth ? ' h5-viewer-smooth' : ''}`} style={{ width: svgFit ? svgFit.w : 0, height: svgFit ? svgFit.h : 0, transform, transformOrigin: 'center', flex: '0 0 auto' }} />
          )}
        </Box>
      ) : null}
      <IconButton
        id="h5-viewer-close" data-layer-bar="" {...named(t('Close'))} onClick={onClose} style={fading}
        sx={{ position: 'absolute', top: 'calc(env(safe-area-inset-top) + 8px)', right: 'calc(env(safe-area-inset-right) + 8px)', color: 'common.white', bgcolor: 'rgba(0, 0, 0, .55)', '&:hover': { bgcolor: 'rgba(40, 40, 40, .8)' }, zIndex: 1 }}
      >
        <Icon name="close" size={22} />
      </IconButton>
      {counterText(index, count) ? (
        <Box
          id="h5-viewer-count" style={fading} role="status" aria-live="polite" aria-label={t('Picture position')}
          sx={{ position: 'absolute', top: 'calc(env(safe-area-inset-top) + 8px)', left: '50%', transform: 'translateX(-50%)', height: 44, display: 'flex', alignItems: 'center', px: 1.5, zIndex: 1, color: 'common.white', typography: 'subtitle2', fontVariantNumeric: 'tabular-nums', pointerEvents: 'none', textShadow: '0 1px 2px rgba(0, 0, 0, .6)' }}
        >{counterText(index, count)}</Box>
      ) : null}
      {count > 1 ? [-1, 1].map(direction => {
        const edge = direction < 0 ? 0 : count - 1;
        return index === edge ? null : (
          <IconButton
            key={direction} id={direction < 0 ? 'h5-viewer-prev' : 'h5-viewer-next'} {...named(t(direction < 0 ? 'Previous picture' : 'Next picture'))} onClick={() => step(direction)}
            sx={{ position: 'absolute', top: '50%', mt: '-22px', [direction < 0 ? 'left' : 'right']: 'calc(env(safe-area-inset-left) + 4px)', zIndex: 1, ...BAR_BUTTON, opacity: hint ? 0.7 : 0, transition: 'opacity .3s', '&:focus-visible': { opacity: 1 }, '@media (hover: hover) and (pointer: fine)': { opacity: 0.45, '&:hover': { opacity: 1 } } }}
          >
            <Icon name={direction < 0 ? 'chevronLeft' : 'treeChevron'} size={22} />
          </IconButton>
        );
      }) : null}
      {item ? (
        <Box
          id="h5-viewer-bar" style={fading} role="toolbar" aria-label={t('Zoom')}
          sx={{ position: 'absolute', left: '50%', transform: 'translateX(-50%)', bottom: 'calc(env(safe-area-inset-bottom) + 12px)', zIndex: 1, display: 'flex', alignItems: 'center', gap: '2px', p: '2px', maxWidth: 'calc(100% - 16px - env(safe-area-inset-left) - env(safe-area-inset-right))', borderRadius: '24px', bgcolor: 'rgba(0, 0, 0, .55)', color: 'common.white', '& > *': { flex: '0 0 auto' } }}
        >
          <IconButton id="h5-viewer-zoom-out" {...named(t('Zoom out'))} onClick={() => zoomStep(-1)} disabled={view.s <= 1.001} sx={BAR_BUTTON}><Icon name="zoomOut" size={22} /></IconButton>
          <ButtonBase id="h5-viewer-zoom-level" {...named(t('Fit to screen'))} onClick={fit} sx={{ ...BAR_TEXT, width: 'auto', minWidth: 60, px: 1 }}>{`${percent}%`}</ButtonBase>
          <IconButton id="h5-viewer-zoom-in" {...named(t('Zoom in'))} onClick={() => zoomStep(1)} disabled={view.s >= max - 0.001} sx={BAR_BUTTON}><Icon name="zoomIn" size={22} /></IconButton>
          <ButtonBase id="h5-viewer-actual" {...named(t('Actual size'))} onClick={actualSize} disabled={!actual} sx={BAR_TEXT}>1:1</ButtonBase>
          {item.download ? (
            <IconButton id="h5-viewer-download" {...named(t('Download original'))} component="a" href={item.download} download={item.name || ''} target="_blank" rel="noopener" sx={BAR_BUTTON}><Icon name="download" size={22} /></IconButton>
          ) : null}
        </Box>
      ) : null}
    </Dialog>
  );
}
