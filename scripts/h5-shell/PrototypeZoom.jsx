import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import { t } from './common.jsx';
import { DURATION, EASING, prefersReducedMotion } from './motion.mjs';
import { TOUCH } from './theme.mjs';
import { FIT_VIEW, ZOOM, clampView, createGestures, isZoomed, percentOf, readTouch, zoomAt } from './prototype-zoom.mjs';

// Zoom and move in the viewer of a prototype ("Zoom and move" in docs/design/prototypes.md), in touch input mode: the wrapper of the device frame is
// translated and scaled (`transform` only; no transition while a finger is down), the fingers come from the stage (touch events here) and from inside the
// sandboxed screens (`tagent-proto-touch` messages of the bridge in lib/prototype-doc.js; `message(frame, data)` takes them), and the arithmetic is in
// prototype-zoom.mjs. The view is a state of this visit: nothing is stored.

// A touch on one of these belongs to it (the stage's own: pins, chips, buttons, the divider of the comparison).
const OWN = 'button, a, input, textarea, select, [role="button"], [role="slider"], .h5-proto-pin';

// `stage`: the element whose own touches count (positioned: the wrapper's offsets are read from it); `nodeRef`: the wrapper that is scaled; `enabled`: where
// zoom is on; `fit`: the frame's scale at rest; `gap`: the room the stage keeps around the frame; `frames()`: the screen iframes; `doubleTap()`: may a double
// tap zoom now; `onMulti()`: a second finger came down.
export function useProtoZoom({ stage, nodeRef, enabled, fit, gap, frames, doubleTap = () => true, onMulti = () => {} }) {
  const [zoomed, setZoomed] = useState(false);
  const latest = useRef({});
  latest.current = { stage, enabled, fit, gap, frames, doubleTap, onMulti };
  const api = useRef(null);

  if (!api.current) {
    let view = FIT_VIEW;
    const listeners = new Set();
    let offset = null; // from the screen coordinates of a screen's fingers to the page's, for the gesture that is on
    const ids = new WeakMap(); // a frame element -> its source name
    const sources = new Map(); // and back
    let count = 0;
    const sourceOf = frame => {
      if (!ids.has(frame)) { count += 1; ids.set(frame, `frame${count}`); sources.set(`frame${count}`, frame); }
      return ids.get(frame);
    };
    // The frame at rest (offsets ignore transforms) and its centre in the page.
    const rest = () => {
      const node = nodeRef.current;
      const { stage: box, gap: room, fit: scale } = latest.current;
      if (!node || !box) return null;
      const width = node.offsetWidth;
      const height = node.offsetHeight;
      const cx = node.offsetLeft + width / 2;
      const cy = node.offsetTop + height / 2;
      const rect = box.getBoundingClientRect();
      return {
        geo: { width, height, fit: scale, area: { left: room - cx, top: room - cy, right: box.clientWidth - room - cx, bottom: box.clientHeight - room - cy } },
        center: { x: rect.left + box.clientLeft + cx, y: rect.top + box.clientTop + cy },
      };
    };
    const geo = () => { const at = rest(); return at ? at.geo : { width: 0, height: 0, fit: 1, area: { left: 0, top: 0, right: 0, bottom: 0 } }; };
    const transformOf = () => (isZoomed(view) ? `translate(${view.x.toFixed(2)}px, ${view.y.toFixed(2)}px) scale(${view.k.toFixed(4)})` : '');
    let drawn = { node: null, text: '' };
    const draw = settle => {
      const node = nodeRef.current;
      if (!node) return;
      node.style.transition = settle && !prefersReducedMotion() ? `transform ${DURATION.rowMove}ms ${EASING.standard}` : 'none';
      node.style.transform = transformOf();
      drawn = { node, text: transformOf() }; // the browser rewrites the style's text: what was asked for is kept here
      node.style.setProperty('--h5-proto-zoom', String(view.k)); // the pins stay their own size
      node.dataset.zoom = view.k.toFixed(3);
    };
    const set = (next, settle = false) => {
      view = next;
      draw(settle);
      setZoomed(isZoomed(view));
      for (const listener of [...listeners]) listener();
    };
    const factorOf = frame => (frame.offsetWidth ? frame.getBoundingClientRect().width / frame.offsetWidth : 1) || 1;
    const post = (frame, message) => { if (frame && frame.contentWindow) frame.contentWindow.postMessage(message, '*'); };
    const gestures = createGestures({
      view: () => view,
      geo,
      set,
      multi: () => latest.current.onMulti(),
      doubleTap: () => latest.current.doubleTap(),
      // What the view cannot take goes to the content of the screen the finger is on.
      scroll: (source, x, y) => {
        const frame = sources.get(source);
        if (!frame || !frame.isConnected) return;
        const factor = factorOf(frame);
        post(frame, { type: 'tagent-proto-zoom-scroll', dx: -x / factor, dy: -y / factor });
      },
    });
    const tell = frame => post(frame, { type: 'tagent-proto-zoom', on: latest.current.enabled, zoomed: isZoomed(view) });
    const reset = (settle = false) => {
      gestures.reset();
      offset = null;
      if (isZoomed(view)) set({ ...FIT_VIEW }, settle);
    };
    const zoomBy = factor => {
      const at = rest();
      if (!at) return;
      const { area } = at.geo;
      const middle = { x: (area.left + area.right) / 2, y: (area.top + area.bottom) / 2 };
      set(zoomAt(view, view.k * factor, middle, middle, at.geo), true);
    };
    let drawnFit = 0;
    api.current = {
      gestures,
      isZoomed: () => isZoomed(view),
      tell,
      reset,
      tellAll: () => latest.current.frames().forEach(tell),
      zoomIn: () => zoomBy(ZOOM.step),
      zoomOut: () => zoomBy(1 / ZOOM.step),
      percent: () => percentOf(view, latest.current.fit),
      subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
      // The stage changed (its size, the frame's scale): the view stays inside it.
      refresh: () => {
        const node = nodeRef.current;
        if (!node || !latest.current.stage) return;
        const { fit: scale } = latest.current;
        const before = drawnFit || scale;
        drawnFit = scale;
        if (isZoomed(view)) {
          // A stage that shrank or grew (the on-screen keyboard) keeps the screen at the size the person zoomed to.
          const next = clampView({ ...view, k: (view.k * before) / scale }, geo());
          if (next.k !== view.k || next.x !== view.x || next.y !== view.y) { set(next); return; }
        }
        if (drawn.node !== node ? isZoomed(view) : drawn.text !== transformOf()) draw(false); // else a settle that runs would be cut
        for (const listener of [...listeners]) listener();
      },
      // What a screen says about its fingers (only from the window of a shown iframe: the caller checks).
      message: (frame, data) => {
        const message = readTouch(data);
        const at = message && latest.current.enabled ? rest() : null;
        if (!at) return;
        const source = sourceOf(frame);
        const name = id => `${source}:${id}`;
        const now = message.t; // the touch's own time: a busy page does not turn a tap into a long press
        if (message.phase === 'start') gestures.keep(source, message.live.map(name));
        if (!gestures.size()) offset = null;
        for (const finger of message.fingers) {
          if (!offset) {
            const box = frame.getBoundingClientRect();
            const factor = factorOf(frame);
            offset = { x: box.left + finger.cx * factor - finger.x, y: box.top + finger.cy * factor - finger.y };
          }
          const x = finger.x + offset.x - at.center.x;
          const y = finger.y + offset.y - at.center.y;
          if (message.phase === 'start') gestures.down({ id: name(finger.id), source, x, y, own: message.own, t: now });
          else if (message.phase === 'move') gestures.move(name(finger.id), x, y);
          else if (message.phase === 'end') { gestures.move(name(finger.id), x, y); gestures.up(name(finger.id), now); }
          else gestures.cancel(name(finger.id));
        }
        if (message.phase === 'end' || message.phase === 'cancel') gestures.keep(source, message.live.map(name));
      },
      center: () => { const at = rest(); return at && at.center; },
      // Moves a zoomed view (the zoom stays) until a point of the page (client px) that lies past the stage's edges is in its middle; else nothing.
      reveal: point => {
        const at = isZoomed(view) ? rest() : null;
        if (!at) return;
        const { area } = at.geo;
        const x = point.x - at.center.x;
        const y = point.y - at.center.y;
        if (x >= area.left && x <= area.right && y >= area.top && y <= area.bottom) return;
        set(clampView({ ...view, x: view.x + (area.left + area.right) / 2 - x, y: view.y + (area.top + area.bottom) / 2 - y }, at.geo), true);
      },
    };
  }

  useLayoutEffect(() => { api.current.refresh(); });
  useEffect(() => { if (!enabled) api.current.reset(); }, [enabled]);
  useEffect(() => { api.current.tellAll(); }, [enabled, zoomed]);

  // The fingers on the stage around the screen (a finger inside a screen is its bridge's: these events never reach the page).
  useEffect(() => {
    if (!stage || !enabled) return undefined;
    const { gestures } = api.current;
    const name = touch => `stage:${touch.identifier}`;
    const held = event => [...event.touches].map(name);
    const each = (event, run) => {
      const center = api.current.center();
      if (!center) return;
      for (const touch of event.changedTouches) run(touch, name(touch), touch.clientX - center.x, touch.clientY - center.y);
    };
    const busy = () => gestures.size() >= 2 || api.current.isZoomed();
    const onStart = event => {
      gestures.keep('stage', held(event));
      each(event, (touch, id, x, y) => {
        if (touch.target instanceof Element && touch.target.closest(OWN)) return;
        gestures.down({ id, source: 'stage', x, y, own: false, t: event.timeStamp });
      });
      if (gestures.size() >= 2 && event.cancelable) event.preventDefault();
    };
    const onMove = event => {
      let mine = false;
      each(event, (touch, id, x, y) => { if (gestures.has(id)) { mine = true; gestures.move(id, x, y); } });
      if (mine && busy() && event.cancelable) event.preventDefault();
    };
    const onEnd = event => {
      each(event, (touch, id) => {
        if (!gestures.has(id)) return;
        if (event.type === 'touchcancel') gestures.cancel(id);
        else gestures.up(id, event.timeStamp);
      });
    };
    stage.addEventListener('touchstart', onStart, { passive: false });
    stage.addEventListener('touchmove', onMove, { passive: false });
    stage.addEventListener('touchend', onEnd, { passive: true });
    stage.addEventListener('touchcancel', onEnd, { passive: true });
    return () => {
      stage.removeEventListener('touchstart', onStart);
      stage.removeEventListener('touchmove', onMove);
      stage.removeEventListener('touchend', onEnd);
      stage.removeEventListener('touchcancel', onEnd);
    };
  }, [stage, enabled]);

  // The stage keeps the browser's own page zoom away: only the prototype is scaled.
  const touchAction = enabled ? (zoomed ? 'none' : 'pan-x pan-y') : undefined;
  return { zoom: api.current, zoomed, touchAction };
}

// The chip over the stage while the view is zoomed: the percent of the real size; a tap goes back to fit.
export function ZoomChip({ zoom }) {
  const percent = useSyncExternalStore(zoom.subscribe, zoom.percent);
  return (
    // The corner is a box of its own: the theme's finger targets give a chip a position of its own.
    <Box sx={{ position: 'absolute', top: 8, right: 8, zIndex: 2, display: 'flex' }}>
      <Chip id="h5-proto-zoom-chip" clickable onClick={() => zoom.reset(true)} label={`${percent}% · ${t('Fit')}`} aria-label={t('Zoom to fit')} title={t('Zoom to fit')}
        sx={{ bgcolor: 'background.paper', boxShadow: 3, fontVariantNumeric: 'tabular-nums', '&:hover, &.Mui-focusVisible': { bgcolor: 'background.paper' }, [TOUCH]: { minHeight: 44, borderRadius: 22 } }} />
    </Box>
  );
}
