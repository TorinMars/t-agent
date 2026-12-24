// The drawing of the long-press fan of the mouse handle ("The long-press fan" in docs/design/page-terminal-mouse-ball.md): two arcs of round buttons around the
// handle's place on the edge, a column of the handle's own buttons on the opposite edge, the open ring where the handle was, the faint dotted arcs, a scrim over
// the terminal, one pill that names the button under the finger and, the first FAN.LABELS times, a legend of every button for a moment.
// The geometry and the rules are fan-model.mjs and fan-items.mjs; the touch is MouseBall.jsx, which drives this component through `api.current`:
//   open({ layout, items, area, labels })   draws the fan (its buttons come out of the ring with a short transform + opacity motion)
//   hover(index)                            the button under the finger (-1 for none): it grows from 36 to 48 px and the pill names it
//   stay(progress)                          the ring around the hovered stay-down button, 0 to 1
//   close({ fade })                         takes the fan away (a 90 ms fade, at once with reduced motion or when `fade` is false)
// Everything is `aria-hidden`: the fan is an extra for a finger or a mouse (the keyboard, the bars and More are the accessible ways to every function). It takes no
// touch itself: the one pointer of the handle carries across the screen, and the finger's nearest button is found by fan-model.mjs. Nothing loops; the motion is
// transform and opacity through motion.mjs; the colours are `theme.handleFan`.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import { Icon } from './Icons.jsx';
import { t } from './common.jsx';
import { FAN, pillPlace } from './fan-model.mjs';
import { GROUP_NAMES } from './fan-items.mjs';
import { DURATION, EASING, REDUCED, play, prefersReducedMotion } from './motion.mjs';
import { LAYER } from './theme.mjs';

const CLOSE_MS = 90; // the fade of a cancel
const LEGEND_MS = 2600; // how long the legend of the first uses stays
const LEGEND_ROW = 18;
const LEGEND_WIDTH = 132;
const RING_LENGTH = 2 * Math.PI * FAN.RING_R;
const OPEN_RING_R = 13.5;
const GROUPS = ['tool', 'view', 'input', 'app', 'handle'];

// The box: the whole viewport, over the terminal, under the bottom bar (z-index 2 in #h5-app, like the handle); it takes no touch.
const BOX = theme => ({
  position: 'fixed', left: 0, top: 0, width: '100%', height: '100%', zIndex: LAYER.handle, pointerEvents: 'none', overflow: 'hidden', userSelect: 'none', WebkitUserSelect: 'none',
  transition: `opacity ${CLOSE_MS}ms ${EASING.accelerate}`,
  '&[data-closing]': { opacity: 0 },
  [REDUCED]: { transition: 'none' },
  '& .h5-fan-scrim': { position: 'absolute', bgcolor: theme.handleFan.scrim },
  '& .h5-fan-guides': { position: 'absolute', left: 0, top: 0, overflow: 'visible' },
  '& .h5-fan-guides path': { fill: 'none', stroke: theme.handleFan.guide, strokeWidth: 1.5, strokeDasharray: '2 5' },
  '& .h5-fan-button': {
    position: 'absolute', width: FAN.BTN, height: FAN.BTN, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', boxSizing: 'border-box',
    color: theme.handleFan.icon, boxShadow: theme.handleFan.shadow, transition: `transform ${DURATION.pulse / 2}ms ${EASING.standard}`, [REDUCED]: { transition: 'none' },
    ...theme.typography.caption, fontWeight: 600, lineHeight: 1,
  },
  '& .h5-fan-button[data-hover]': { zIndex: 3 },
  '& .h5-fan-button[data-on]': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: 2 }, // a switch that is on (Study mode)
  ...Object.fromEntries(GROUPS.map(group => [`& .h5-fan-button[data-group="${group}"]`, { bgcolor: theme.handleFan[group] }])),
  '& .h5-fan-ring': { position: 'absolute', overflow: 'visible' },
  '& .h5-fan-stay': { position: 'absolute', width: FAN.RING, height: FAN.RING, overflow: 'visible', transform: 'rotate(-90deg)', zIndex: 4 },
  '& .h5-fan-stay circle': { fill: 'none', strokeWidth: 3 },
  '& .h5-fan-stay .h5-fan-stay-track': { stroke: theme.handleFan.track },
  '& .h5-fan-stay .h5-fan-stay-fill': { stroke: theme.handleFan.ring, strokeLinecap: 'round', strokeDasharray: RING_LENGTH, strokeDashoffset: RING_LENGTH },
  // The pill: the notice material of the page, one small label above the fan (or beside a button of the column).
  '& .h5-fan-pill': {
    position: 'absolute', zIndex: 5, display: 'flex', alignItems: 'center', gap: 1, minHeight: 36, boxSizing: 'border-box', px: '12px', py: '3px', borderRadius: '14px',
    bgcolor: theme.notices.surface, backdropFilter: theme.notices.blur, WebkitBackdropFilter: theme.notices.blur, border: `1px solid ${theme.notices.border}`,
    boxShadow: theme.notices.shadow, maxWidth: 'calc(100vw - 16px)', color: theme.palette.text.primary, whiteSpace: 'nowrap',
  },
  '& .h5-fan-pill i': { width: 8, height: 8, borderRadius: 4, flex: 'none' },
  '& .h5-fan-pill b': { display: 'block', ...theme.typography.body2, fontWeight: 500, lineHeight: '16px' },
  '& .h5-fan-pill small': { display: 'block', ...theme.typography.caption, lineHeight: '14px', color: theme.palette.text.secondary },
  ...Object.fromEntries(GROUPS.map(group => [`& .h5-fan-pill[data-group="${group}"] i`, { bgcolor: theme.handleFan[group] }])),
  '& .h5-fan-legend': {
    position: 'absolute', zIndex: 5, boxSizing: 'border-box', width: LEGEND_WIDTH, py: 1, px: 1.25, borderRadius: '14px', bgcolor: theme.notices.surface,
    backdropFilter: theme.notices.blur, WebkitBackdropFilter: theme.notices.blur, border: `1px solid ${theme.notices.border}`, boxShadow: theme.notices.shadow,
    transition: `opacity ${DURATION.pulse}ms ${EASING.accelerate}`, [REDUCED]: { transition: 'none' }, '&[data-gone]': { opacity: 0 },
  },
  '& .h5-fan-legend div': { display: 'flex', alignItems: 'center', gap: 1, height: LEGEND_ROW, ...theme.typography.caption, fontWeight: 500, lineHeight: '16px', color: theme.palette.text.primary, whiteSpace: 'nowrap' },
  '& .h5-fan-legend i': { width: 8, height: 8, borderRadius: 4, flex: 'none' },
  ...Object.fromEntries(GROUPS.map(group => [`& .h5-fan-legend div[data-group="${group}"] i`, { bgcolor: theme.handleFan[group] }])),
});

// The open ring where the handle was: the 36 px disc with the five hues of the groups as segments of a ring and an empty middle.
function OpenRing({ at }) {
  const circle = 2 * Math.PI * OPEN_RING_R;
  const segment = circle / GROUPS.length - 4;
  return (
    <Box component="svg" className="h5-fan-ring" width={36} height={36} viewBox="0 0 36 36" sx={{ left: at.x - 18, top: at.y - 18 }} aria-hidden="true" focusable="false">
      <circle cx="18" cy="18" r="16.5" fill="#111418" />
      {GROUPS.map((group, index) => (
        <Box key={group} component="circle" cx="18" cy="18" r={OPEN_RING_R} fill="none" strokeWidth="5" strokeDasharray={`${segment.toFixed(1)} ${(circle - segment).toFixed(1)}`}
          transform={`rotate(${-90 + index * 72 + 4} 18 18)`} sx={theme => ({ stroke: theme.handleFan[group] })} />
      ))}
    </Box>
  );
}

// The faint dotted arc behind each arc of buttons, a little longer than its first and last button.
function guideOf(layout) {
  const sign = layout.side === 'left' ? -1 : 1;
  return layout.arcs.map(arc => {
    const half = ((arc.count - 1) / 2) * arc.step + 9;
    const at = angle => [layout.centre.x + sign * arc.r * Math.cos(angle * Math.PI / 180), layout.centre.y - arc.r * Math.sin(angle * Math.PI / 180)];
    const [x1, y1] = at(half);
    const [x2, y2] = at(-half);
    return `M${x1.toFixed(1)} ${y1.toFixed(1)} A${arc.r} ${arc.r} 0 0 ${layout.side === 'left' ? 0 : 1} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
  });
}

// Where the legend of every button of the first uses goes: the free band between the column and the arcs, centred on the middle of the free box. null when it
// does not fit (a narrow band or a short box): the person then sees the label of the button under the finger only.
export function legendPlace({ layout, area, rows }) {
  const arcXs = layout.points.filter(point => point.arc >= 0).map(point => point.x);
  if (!arcXs.length) return null;
  const columnEdge = layout.side === 'left' ? area.left + FAN.COLX + FAN.BTN / 2 : area.right - FAN.COLX - FAN.BTN / 2;
  const fanEdge = layout.side === 'left' ? Math.min(...arcXs) - FAN.BTN / 2 : Math.max(...arcXs) + FAN.BTN / 2;
  const low = layout.side === 'left' ? columnEdge + 12 : fanEdge + 12;
  const high = layout.side === 'left' ? fanEdge - 12 : columnEdge - 12;
  const height = rows * LEGEND_ROW + 16;
  if (high - low < LEGEND_WIDTH || height > layout.box.y1 - layout.box.y0 + FAN.FREE) return null;
  const middle = (layout.box.y0 + layout.box.y1) / 2;
  return { left: low + (high - low - LEGEND_WIDTH) / 2, top: Math.max(area.top + 4, Math.min(area.bottom - height - 4, middle - height / 2)), height };
}

export function HandleFan({ api }) {
  const [fan, setFan] = useState(null); // { layout, items, area, labels, hover, key, closing }
  const root = useRef(null);
  const pill = useRef(null);
  const legend = useRef(null);
  const stayFill = useRef(null);
  const stayRing = useRef(null);
  const seq = useRef(0);
  const timer = useRef(0);
  const legendTimer = useRef(0);

  const close = useCallback(({ fade = true } = {}) => {
    clearTimeout(timer.current);
    clearTimeout(legendTimer.current);
    timer.current = 0;
    setFan(current => {
      if (!current) return null;
      if (!fade || prefersReducedMotion()) return null;
      timer.current = setTimeout(() => setFan(null), CLOSE_MS);
      return { ...current, closing: true };
    });
  }, []);
  useEffect(() => {
    api.current = {
      open: spec => { clearTimeout(timer.current); seq.current += 1; setFan({ ...spec, hover: -1, key: seq.current, closing: false }); },
      hover: index => setFan(current => (current && !current.closing && current.hover !== index ? { ...current, hover: index } : current)),
      stay: progress => {
        const fill = stayFill.current;
        if (!fill) return;
        const shown = prefersReducedMotion() ? (progress >= 1 ? 1 : 0) : progress; // with reduced motion the ring does not fill: it shows whole once chosen
        fill.style.strokeDashoffset = `${RING_LENGTH * (1 - shown)}px`;
        if (stayRing.current) stayRing.current.style.opacity = shown > 0 ? '1' : '0';
      },
      close,
    };
    return () => { clearTimeout(timer.current); clearTimeout(legendTimer.current); if (api.current && api.current.close === close) api.current = null; };
  }, [api, close]);

  // The short opening: the box fades in, each button comes out of the ring (transform and opacity, 160 ms, decelerate); with reduced motion only a short fade.
  useLayoutEffect(() => {
    if (!fan || !root.current) return;
    play(root.current, 'fan-open', [{ opacity: 0 }, { opacity: 1 }], { duration: DURATION.pulse, easing: EASING.decelerate });
    const from = fan.layout.ring;
    root.current.querySelectorAll('.h5-fan-button').forEach((el, index) => {
      const point = fan.layout.points[index];
      if (!point) return;
      play(el, 'fan-open', [
        { opacity: 0, transform: `translate(${from.x - point.x}px, ${from.y - point.y}px) scale(0.4)` },
        { opacity: 1, transform: 'translate(0, 0) scale(1)' },
      ], { duration: DURATION.pulse, easing: EASING.decelerate });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fan && fan.key]);

  const hover = fan ? fan.hover : -1;
  const item = fan && hover >= 0 ? fan.items[hover] : null;
  // The pill goes beside the button under the finger once it is drawn (its size is measured).
  useLayoutEffect(() => {
    const el = pill.current;
    if (!fan || !el || !item) return;
    const place = pillPlace({ layout: fan.layout, index: hover, area: fan.area, size: { width: el.offsetWidth, height: el.offsetHeight } });
    if (!place) return;
    el.style.left = `${place.left}px`;
    el.style.top = `${place.top}px`;
  }, [fan, hover, item]);
  // The legend of the first uses: shown until the finger meets the first button or for a moment, then gone.
  const showLegend = Boolean(fan && fan.labels && !fan.closing);
  const legendAt = fan && fan.labels ? legendPlace({ layout: fan.layout, area: fan.area, rows: fan.items.length }) : null;
  useEffect(() => {
    if (!fan || !fan.labels || !legendAt) return undefined;
    clearTimeout(legendTimer.current);
    legendTimer.current = setTimeout(() => { if (legend.current) legend.current.setAttribute('data-gone', ''); }, LEGEND_MS);
    return () => clearTimeout(legendTimer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fan && fan.key]);
  useEffect(() => { if (item && legend.current) legend.current.setAttribute('data-gone', ''); }, [item]);

  if (!fan) return null;
  const { layout, items, area } = fan;
  return (
    <Box ref={root} id="h5-handle-fan" className="h5-handle-fan" aria-hidden="true" data-side={layout.side} data-docked={layout.docked ? '' : undefined} data-closing={fan.closing ? '' : undefined} sx={BOX}>
      <div className="h5-fan-scrim" style={{ left: area.left, top: area.top, width: area.right - area.left, height: area.bottom - area.top }} />
      <svg className="h5-fan-guides" width="1" height="1" aria-hidden="true" focusable="false">{guideOf(layout).map((d, index) => <path key={index} d={d} />)}</svg>
      <OpenRing at={layout.ring} />
      {items.map((it, index) => {
        const point = layout.points[index];
        if (!point) return null;
        const hovered = index === hover;
        return (
          <div key={it.id} className="h5-fan-button" data-fan-button={it.id} data-group={it.group} data-hover={hovered ? '' : undefined} data-on={it.on ? '' : undefined} data-index={index}
            style={{ left: point.x - FAN.BTN / 2, top: point.y - FAN.BTN / 2, transform: hovered ? `scale(${FAN.HOVER / FAN.BTN})` : undefined }}>
            {it.icon ? <Icon name={it.icon} size={18} /> : <span>{it.text}</span>}
          </div>
        );
      })}
      {item ? (
        <>
          <svg ref={stayRing} className="h5-fan-stay" viewBox="0 0 62 62" style={{ left: layout.points[hover].x - FAN.RING / 2, top: layout.points[hover].y - FAN.RING / 2, opacity: 0 }} aria-hidden="true" focusable="false">
            <circle className="h5-fan-stay-track" cx="31" cy="31" r={FAN.RING_R} />
            <circle ref={stayFill} className="h5-fan-stay-fill" cx="31" cy="31" r={FAN.RING_R} />
          </svg>
          <div ref={pill} className="h5-fan-pill" data-group={item.group} data-for={item.id}>
            <i />
            <div><b>{t(item.label)}</b><small>{t(item.note)}</small></div>
          </div>
        </>
      ) : null}
      {showLegend && legendAt ? (
        <div ref={legend} className="h5-fan-legend" style={{ left: legendAt.left, top: legendAt.top }}>
          {items.map(it => <div key={it.id} data-group={it.group} title={t(GROUP_NAMES[it.group])}><i />{t(it.label)}</div>)}
        </div>
      ) : null}
    </Box>
  );
}
