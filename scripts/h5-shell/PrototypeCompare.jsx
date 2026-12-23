import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import IconButton from '@mui/material/IconButton';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { alpha } from '@mui/material/styles';
import { api, errorText, named, t, keep } from './common.jsx';
import { Icon } from './Icons.jsx';
import { overlay } from './overlay.mjs';
import { TOUCH } from './theme.mjs';
import { DeviceFrame, useSize } from './PrototypeFrame.jsx';
import { ZoomChip, useProtoZoom } from './PrototypeZoom.jsx';
import { tf } from './prototype-words.mjs';
import {
  MARKS, clampPercent, compareSnapshots, firstCompareScreen, fitScale, needsSync, percentAt, reasonWords, scrollFraction, sidesOf, sliderKey, srcdocOf,
} from './prototypes-model.mjs';

// The compare view of two versions of a prototype ("Versions and comparison" in docs/design/prototypes.md), in the viewer's area: the same screen of both
// versions, side by side (a computer) or stacked under a divider the person drags (every device, the only way on a phone), the screens below as chips marked
// added, removed, changed or unchanged. Both screens are drawn the way the viewer draws one: <iframe sandbox="allow-scripts" srcdoc> from srcdocOf (no
// allow-same-origin, the same CSP, no network); what they tell the page is read only from `message` events whose source is one of the two iframes' windows,
// and only a link to a screen the sender's own version has, and its scroll position, are used.

const LABEL_HEIGHT = 32;
const SIDE = 'side';
const SLIDER = 'slider';
const WORDS = { added: 'Added', removed: 'Removed', changed: 'Changed', unchanged: 'Unchanged' };

export function CompareView({ id, a, b, mode, phone, touch = false, frame, deviceControls, onMode, onBack }) {
  const [snaps, setSnaps] = useState(null); // { a, b }: the two snapshots
  const [error, setError] = useState('');
  const [screenId, setScreenId] = useState('');
  const [percent, setPercent] = useState(50);
  const snapsRef = useRef(null);
  snapsRef.current = snaps;
  const frameA = useRef(null);
  const frameB = useRef(null);
  const metas = useRef({ a: null, b: null });
  const stageRef = useRef(null);
  const [stageEl, setStageEl] = useState(null); // the same element, for the zoom's own touch listeners
  const stageRefs = useCallback(el => { stageRef.current = el; setStageEl(el); }, []);
  const stage = useSize(stageRef);
  const zoomNode = useRef(null); // around what is compared: both screens zoom and move together
  const zoomRef = useRef(null);
  const effective = phone ? SLIDER : mode;

  const load = useCallback(async () => {
    setError('');
    try {
      const base = `/api/prototypes/${encodeURIComponent(id)}/versions`;
      const [first, second] = await Promise.all([api('GET', `${base}/${a}`), api('GET', `${base}/${b}`)]);
      const next = { a: first, b: second };
      setSnaps(next);
      setScreenId(current => (current && [...first.screens, ...second.screens].some(screen => screen.id === current) ? current : firstCompareScreen(compareSnapshots(first, second), second.start)));
    } catch (failure) { setError(errorText(failure) || t('The versions could not be read')); }
  }, [id, a, b]);
  useEffect(() => { setSnaps(null); void load(); }, [load]);

  const result = useMemo(() => (snaps ? compareSnapshots(snaps.a, snaps.b) : null), [snaps]);
  const sides = snaps ? sidesOf(screenId, snaps.a, snaps.b) : { a: null, b: null };
  const entry = result ? result.screens.find(screen => screen.id === screenId) || null : null;
  const srcA = useMemo(() => (sides.a ? srcdocOf({ html: sides.a.html, css: snaps.a.css }) : ''), [sides.a && sides.a.html, snaps && snaps.a.css]); // eslint-disable-line react-hooks/exhaustive-deps
  const srcB = useMemo(() => (sides.b ? srcdocOf({ html: sides.b.html, css: snaps.b.css }) : ''), [sides.b && sides.b.html, snaps && snaps.b.css]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { metas.current = { a: null, b: null }; }, [screenId, effective, snaps]);

  // What the screens tell the page: only from the window of one of the two iframes. A link moves both to that screen when the version it came from has it
  // (the other side then shows "Not in this version" when it has not); the scroll position of one side is applied to the other as a fraction.
  useEffect(() => {
    const onMessage = message => {
      const win = message.source;
      const side = frameA.current && win === frameA.current.contentWindow ? 'a' : frameB.current && win === frameB.current.contentWindow ? 'b' : '';
      if (!side) return;
      const data = message.data;
      if (!data || typeof data !== 'object' || typeof data.type !== 'string') return;
      const own = snapsRef.current && snapsRef.current[side];
      if (data.type === 'tagent-proto-touch') { zoomRef.current.message((side === 'a' ? frameA : frameB).current, data); return; }
      if (data.type === 'tagent-proto-go' && typeof data.screen === 'string') {
        if (own && own.screens.some(screen => screen.id === data.screen)) setScreenId(data.screen);
      } else if (data.type === 'tagent-proto-meta') {
        const number = value => (Number.isFinite(value) ? value : 0);
        const meta = { scrollY: number(data.scrollY), height: number(data.height), width: number(data.width), viewHeight: number(data.viewHeight) };
        const before = metas.current[side];
        metas.current[side] = meta;
        const other = side === 'a' ? 'b' : 'a';
        const target = (other === 'a' ? frameA : frameB).current;
        const fraction = scrollFraction(meta);
        if (!target || !target.contentWindow || (before && !needsSync(fraction, scrollFraction(before)))) return;
        if (metas.current[other] && !needsSync(fraction, scrollFraction(metas.current[other]))) return;
        target.contentWindow.postMessage({ type: 'tagent-proto-scroll', fraction }, '*');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const gap = phone ? 8 : 24;
  const both = sides.a && sides.b;
  const availWidth = effective === SIDE ? (stage.width - gap * 3) / 2 : stage.width - gap * 2;
  const scale = fitScale({ width: availWidth, height: stage.height - gap * 2 - LABEL_HEIGHT }, frame, 1);
  // Zoom and move, as in the viewer ("Zoom and move" in docs/design/prototypes.md); another device or rotation starts at fit again.
  const { zoom, zoomed, touchAction } = useProtoZoom({ stage: stageEl, nodeRef: zoomNode, enabled: touch && Boolean(snaps), fit: scale, gap, frames: () => [frameA.current, frameB.current] });
  zoomRef.current = zoom;
  useEffect(() => { zoom.reset(); }, [frame.device, frame.width]); // eslint-disable-line react-hooks/exhaustive-deps -- `zoom` is one object

  const label = (side, number) => (
    <Box className="h5-proto-compare-label" data-side={side} sx={{ display: 'flex', alignItems: 'center', gap: 0.75, height: LABEL_HEIGHT, minWidth: 0 }}>
      <Chip size="small" label={side.toUpperCase()} color={side === 'a' ? 'default' : 'primary'} sx={{ height: 20, '& .MuiChip-label': { px: 0.75, fontWeight: 600 } }} />
      <Typography variant="body2" noWrap>{tf('Version {1}', number)}</Typography>
    </Box>
  );
  const iframe = (side, source, screen) => (
    <iframe key={`${side}:${screen.id}:${source.length}`} ref={side === 'a' ? frameA : frameB} className="h5-proto-compare-screen" data-side={side} title={`${keep(screen.name)} (${tf('Version {1}', side === 'a' ? a : b)})`}
      sandbox="allow-scripts" srcDoc={source} onLoad={event => zoom.tell(event.currentTarget)} style={{ width: frame.width, height: frame.height, border: 0, display: 'block', background: '#fff' }} />
  );
  const missing = (side, number) => (
    <Box className="h5-proto-compare-missing" data-side={side}
      sx={{ width: frame.outerWidth * scale, height: frame.outerHeight * scale, border: 2, borderStyle: 'dashed', borderColor: 'divider', borderRadius: `${frame.rounded * scale}px`, display: 'grid', placeItems: 'center', textAlign: 'center', color: 'text.secondary', p: 2, boxSizing: 'border-box' }}>
      <Typography variant="body2">{tf('Not in version {1}', number)}</Typography>
    </Box>
  );
  const framed = (side, source, screen, number) => (screen
    ? <DeviceFrame frame={frame} scale={scale} name={screen.name}>{iframe(side, source, screen)}</DeviceFrame>
    : missing(side, number));

  let body = null;
  if (snaps && entry) {
    if (effective === SIDE) {
      body = (
        <Box sx={{ display: 'flex', gap: `${gap}px`, alignItems: 'flex-start', justifyContent: 'center' }}>
          {[['a', sides.a, srcA, a], ['b', sides.b, srcB, b]].map(([side, screen, source, number]) => (
            <Box key={side} className="h5-proto-compare-pane" data-side={side} sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
              {label(side, number)}
              {framed(side, source, screen, number)}
            </Box>
          ))}
        </Box>
      );
    } else if (!both) {
      const side = sides.a ? 'a' : 'b';
      body = (
        <Box className="h5-proto-compare-pane" data-side={side} sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
          {label(side, side === 'a' ? a : b)}
          {framed(side, side === 'a' ? srcA : srcB, side === 'a' ? sides.a : sides.b, side === 'a' ? a : b)}
        </Box>
      );
    } else {
      body = (
        <Box className="h5-proto-compare-pane" data-mode="slider" sx={{ display: 'flex', flexDirection: 'column', width: frame.outerWidth * scale }}>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1 }}>{label('a', a)}{label('b', b)}</Box>
          <SliderFrame frame={frame} scale={scale} name={sides.b.name} percent={percent} onPercent={setPercent}>
            {iframe('a', srcA, sides.a)}
            <Box className="h5-proto-compare-over" sx={{ position: 'absolute', inset: 0, clipPath: `inset(0 0 0 ${percent}%)` }}>{iframe('b', srcB, sides.b)}</Box>
          </SliderFrame>
        </Box>
      );
    }
  }

  const counts = result ? result.counts : { added: 0, removed: 0, changed: 0 };
  const note = entry ? (entry.status === 'changed' ? `${t(WORDS.changed)}: ${reasonWords(entry.reasons).map(word => t(word)).join(', ')}`
    : entry.status === 'added' ? tf('Only in version {1}', b) : entry.status === 'removed' ? tf('Only in version {1}', a) : t(WORDS.unchanged)) : '';

  return (
    <>
      <AppBar position="static" color="inherit" elevation={0} sx={{ backgroundImage: overlay(1), borderBottom: 1, borderColor: 'divider', flex: '0 0 auto' }}>
        <Toolbar sx={{ gap: 0.5, minHeight: phone ? 56 : 48, [TOUCH]: { minHeight: 56 }, px: { xs: 1, sm: 2 } }}>
          <IconButton id="h5-proto-compare-back" onClick={onBack} sx={{ ml: -0.5 }} {...named(t('Back'))}><Icon name="back" size={22} /></IconButton>
          <Box sx={{ flex: 1, minWidth: 0, mx: 0.5 }}>
            <Typography id="h5-proto-compare-title" variant="subtitle1" component="h1" noWrap sx={{ fontWeight: 500, lineHeight: 1.3 }}>{t('Compare versions')}</Typography>
            <Typography id="h5-proto-compare-subtitle" variant="caption" color="text.secondary" noWrap component="div">{tf('Version {1} and version {2}', a, b)}</Typography>
          </Box>
          {deviceControls}
          {phone ? null : (
            <ToggleButtonGroup id="h5-proto-compare-mode" exclusive size="small" value={mode} aria-label={t('Comparison')} onChange={(event, value) => { if (value) onMode(value); }} sx={{ ml: 0.5 }}>
              <ToggleButton id="h5-proto-compare-side" value={SIDE} sx={{ px: 1.5, textTransform: 'none' }}>{t('Side by side')}</ToggleButton>
              <ToggleButton id="h5-proto-compare-slider" value={SLIDER} sx={{ px: 1.5, textTransform: 'none' }}>{t('Slider')}</ToggleButton>
            </ToggleButtonGroup>
          )}
        </Toolbar>
      </AppBar>
      {error ? <Alert id="h5-proto-compare-error" severity="error" sx={{ m: 2 }} action={<Button color="inherit" size="small" onClick={() => void load()}>{t('Retry')}</Button>}>{error}</Alert> : null}
      {!snaps && !error ? <Typography variant="body2" color="text.secondary" sx={{ p: 3 }}>{t('Loading…')}</Typography> : null}
      {snaps ? (
        <>
          <Box ref={stageRefs} id="h5-proto-compare-stage" data-mode={effective} sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: touch ? 'clip' : 'hidden', touchAction, position: 'relative', p: `${gap}px`, bgcolor: theme => alpha(theme.palette.common.black, 0.2) }}>
            <Box ref={zoomNode} className="h5-proto-zoom" sx={{ display: 'flex', flex: '0 0 auto' }}>{body}</Box>
            {zoomed ? <ZoomChip zoom={zoom} /> : null}
          </Box>
          <Box sx={{ flex: '0 0 auto', borderTop: 1, borderColor: 'divider', bgcolor: 'background.paper', backgroundImage: overlay(1) }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, px: 2, pt: 1, flexWrap: 'wrap' }}>
              <Typography id="h5-proto-compare-note" variant="caption" color="text.secondary" sx={{ flex: '1 1 auto' }}>{entry ? `${keep(entry.name)}: ${note}` : ''}</Typography>
              <Typography id="h5-proto-compare-summary" variant="caption" color="text.secondary">{tf('{1} changed, {2} added, {3} removed', counts.changed, counts.added, counts.removed)}{result && result.cssChanged ? ` · ${t('Styles changed')}` : ''}</Typography>
            </Box>
            <Box id="h5-proto-compare-screens" role="toolbar" aria-label={t('Screens')} sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1, py: 1, overflowX: 'auto' }}>
              {result.screens.map(screen => {
                const mark = MARKS[screen.status];
                const current = screen.id === screenId;
                return (
                  <Chip key={screen.id} className="h5-proto-compare-chip" data-screen={screen.id} data-status={screen.status} clickable aria-current={current ? 'true' : undefined}
                    aria-label={`${keep(screen.name)}, ${t(mark.word)}`} color={mark.color} variant={current ? 'filled' : 'outlined'}
                    icon={mark.icon ? <Icon name={mark.icon} size={16} /> : undefined}
                    label={(<><span translate="no">{screen.name}</span>{screen.status === 'unchanged' ? null : <Box component="span" sx={{ ml: 0.75, typography: 'caption', opacity: 0.85 }}>{t(mark.word)}</Box>}</>)}
                    onClick={() => setScreenId(screen.id)} sx={{ flex: '0 0 auto', maxWidth: 260, [TOUCH]: { minHeight: 44, borderRadius: 22 } }} />
                );
              })}
            </Box>
          </Box>
        </>
      ) : null}
    </>
  );
}

// One frame with two screens stacked in it (the children: the lower one and the upper one, clipped from the divider) and the divider over it. The divider is a
// slider (role, aria-valuenow, Left and Right move it by 5 points) and follows the pointer or finger while it is dragged, with and without reduced motion
// (it has no transition at all). It lies outside the scaled frame, so its touch target stays 44px in touch input mode whatever the scale.
function SliderFrame({ frame, scale, name, percent, onPercent, children }) {
  const wrap = useRef(null);
  const dragging = useRef(false);
  const left = frame.edge * scale;
  const width = frame.width * scale;
  const top = (frame.edge + frame.bar) * scale;
  const height = frame.height * scale;
  const move = clientX => {
    const rect = wrap.current.getBoundingClientRect();
    const zoomedBy = wrap.current.offsetWidth ? rect.width / wrap.current.offsetWidth : 1; // the view may be zoomed
    onPercent(percentAt(clientX, rect.left + left * zoomedBy, width * zoomedBy));
  };
  const grip = { flex: '0 0 auto', width: 32, height: 32, borderRadius: '50%', bgcolor: 'primary.main', color: 'primary.contrastText', display: 'grid', placeItems: 'center', boxShadow: 3, position: 'relative' };
  return (
    <Box ref={wrap} className="h5-proto-slider-frame" sx={{ position: 'relative', width: frame.outerWidth * scale, height: frame.outerHeight * scale, flex: '0 0 auto' }}>
      <DeviceFrame frame={frame} scale={scale} name={name}>{children}</DeviceFrame>
      <Box id="h5-proto-slider-handle" role="slider" tabIndex={0} aria-label={t('Comparison divider')} aria-orientation="horizontal" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}
        aria-valuetext={tf('{1}% of the screen shows version A', Math.round(percent))} title={t('Drag to compare')} data-percent={percent}
        onPointerDown={event => { dragging.current = true; event.currentTarget.setPointerCapture(event.pointerId); event.preventDefault(); move(event.clientX); }}
        onPointerMove={event => { if (dragging.current) move(event.clientX); }}
        onPointerUp={event => { dragging.current = false; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
        onPointerCancel={() => { dragging.current = false; }}
        onKeyDown={event => { const next = sliderKey(event.key, percent); if (next !== null) { event.preventDefault(); onPercent(clampPercent(next)); } }}
        sx={{ position: 'absolute', transform: 'scaleX(calc(1 / var(--h5-proto-zoom, 1)))', left: left + (width * percent) / 100 - 12, top, width: 24, height, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'ew-resize', touchAction: 'none', outline: 'none',
          [TOUCH]: { width: 44, left: left + (width * percent) / 100 - 22 },
          '&::before': { content: '""', position: 'absolute', top: 0, bottom: 0, left: '50%', width: 2, ml: '-1px', bgcolor: 'primary.main' },
          '&:focus-visible > span': { outline: '2px solid', outlineColor: 'primary.light', outlineOffset: 2 } }}>
        <Box component="span" sx={{ ...grip, transform: 'scaleY(calc(1 / var(--h5-proto-zoom, 1)))' }}><Icon name="swap" size={18} /></Box>
      </Box>
    </Box>
  );
}
