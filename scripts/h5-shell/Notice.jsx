// The in-app notices of the page (`ui.notify`, `ui.notifyEvent`; state.notices), in the platform's notification look: on a phone (touch input) banners
// that slide down from the top and capsules, on a computer (pointer input) cards at the top right and capsules at the top centre. Drawn at start, unlike the
// dialogs of Dialogs.jsx, which are a chunk of their own. The rules (shapes, timings, gestures, keys, the store) are in "In-app notices" in docs/design/toast.md;
// the list logic and the timers are in notices-model.mjs. It never takes the focus, never closes the on-screen keyboard, and lets every tap beside its own
// surface through to the page (`pointer-events` only on the notices themselves).
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import Typography from '@mui/material/Typography';
import { keyframes } from '@mui/material/styles';
import { t } from './common.jsx';
import { ReleaseNotes } from './ReleaseNotes.jsx';
import { Icon } from './Icons.jsx';
import { TOUCH } from './theme.mjs';
import { LONG_TEXT, createTimers, durationFor, layout, newest, splitError, timeText } from './notices-model.mjs';
import { REDUCED, prefersReducedMotion as reduced } from './motion.mjs';
import { isApp } from './store.mjs';
import { DRAWER_RAIL_PX } from './nav-model.mjs';
import { useBackSurface } from './use-back-surface.mjs';
import { SHEET_DRAG, velocityOf } from './sheet-drag.mjs';

const slideDown = keyframes({ from: { transform: 'translateY(-140%)', opacity: 0.4 }, to: { transform: 'none', opacity: 1 } });
const slideLeft = keyframes({ from: { transform: 'translateX(32px)', opacity: 0 }, to: { transform: 'none', opacity: 1 } });
const popIn = keyframes({ from: { transform: 'translateY(-24px) scale(0.92)', opacity: 0 }, to: { transform: 'none', opacity: 1 } });
const fade = keyframes({ from: { opacity: 0 }, to: { opacity: 1 } });
const fadeOut = keyframes({ from: { opacity: 1 }, to: { opacity: 0 } });
const LEAVE_MS = 200; // the exit animation of a notice that expires or is closed
const LONG_PRESS_MS = 450;
const MOVE_SLOP = 6; // px a finger may move and still be a tap
const DISMISS_PX = 36; // a swipe this far up sends a banner or a capsule away
const SIDE_PX = 48; // and this far to the left or right (a banner of the list: twice DISMISS_PX); a quick flick (the sheets' numbers) needs less
const EXPAND_PX = 24; // a pull this far down opens a banner

// The one material of every notice (the theme's `notices`): translucent with a blur where the browser can blur, the same colour solid where it cannot.
const material = theme => ({
  bgcolor: theme.notices.solid, color: 'text.primary', boxShadow: `inset 0 0 0 1px ${theme.notices.border}, ${theme.notices.shadow}`, // the hairline is a shadow: it takes no room
  '@supports ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)))': { bgcolor: theme.notices.surface, backdropFilter: theme.notices.blur, WebkitBackdropFilter: theme.notices.blur },
});
// Nothing a notice does may move the focus or close the keyboard: a press on it does not take the focus (a keyboard still reaches its buttons).
const keepFocus = { onMouseDown: event => event.preventDefault(), onPointerDown: event => { if (event.pointerType === 'mouse') event.preventDefault(); } };

const KINDS = { attention: { icon: 'attention', accent: true }, session: { icon: 'terminalKeyboard' }, link: { icon: 'link' }, device: { icon: 'sync' }, update: { icon: 'download' } };
const MARKS = { success: { icon: 'attentionDone', color: 'success.light' }, info: { icon: 'infoCircle', color: 'info.light' }, warning: { icon: 'warning', color: 'warning.light' }, error: { icon: 'closeCircle', color: 'error.light' } };

const words = { now: () => t('now'), ago: minutes => t('{1} min ago').replace('{1}', String(minutes)) };
const useNow = active => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 20000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
};
// While a phone's navigation drawer is open (`body.h5-tasks-open`, set by App.jsx on the narrow layout only) the notices keep clear of its rail: they start
// 8px right of it, so a banner never lies over the rail's items ("While the drawer is open" in docs/design/toast.md).
const DRAWER_OPEN = 'body.h5-tasks-open &';
const RAIL_CLEAR = DRAWER_RAIL_PX + 8; // the rail with its line, and the banner's margin
const BAR = 'var(--h5-notice-bar, 0px)'; // the bottom of the top full-screen layer's bar, set on the container (useLayerBar)
const HIDDEN = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' };
const roleOf = notice => (notice.type === 'error' ? 'alert' : 'status');

// The icon tile of an event: the T-Attention icon on the notice colour, the others on a grey tile.
function Tile({ notice }) {
  const kind = KINDS[notice.kind] || KINDS.attention;
  return (
    <Box className="h5-notice-icon" aria-hidden="true" sx={theme => ({
      flex: '0 0 auto', width: theme.notices.tileSize, height: theme.notices.tileSize, borderRadius: `${theme.notices.radius.tile}px`, display: 'grid', placeItems: 'center',
      bgcolor: kind.accent ? 'notice.main' : theme.notices.tile, color: kind.accent ? 'notice.contrastText' : 'text.primary',
    })}><Icon name={kind.icon} size={22} /></Box>
  );
}

// Title, time and text of an event (the same in a banner and in a card). `clamp`: the lines of the text before it is cut; 0 shows it all.
function EventText({ notice, now, clamp = 2, scroll = false }) {
  return (
    <Box sx={{ flex: notice.rows || notice.notes ? '1 1 0' : '1 1 auto', minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1 }}>
        <Typography className="h5-notice-title" variant="subtitle2" component="div" sx={{ flex: '1 1 auto', minWidth: 0, fontWeight: 600, lineHeight: 1.4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{notice.title}</Typography>
        <Typography className="h5-notice-time" variant="caption" component="div" color="text.secondary" sx={{ flex: '0 0 auto' }}>{timeText(notice.time, now, { now: words.now(), ago: words.ago })}</Typography>
      </Box>
      {notice.message ? (
        <Typography className="h5-notice-message" variant="body2" component="div" sx={{
          overflowWrap: 'anywhere', ...(clamp ? { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: clamp, overflow: 'hidden' } : null),
          ...(scroll ? { maxHeight: '9.6em', overflowY: 'auto', overscrollBehavior: 'contain', touchAction: 'pan-y' } : null),
        }}>{notice.message}</Typography>
      ) : null}
    </Box>
  );
}

// What the newer versions bring, under the text of the notice. The list scrolls inside it: a finger or a click on it starts no gesture of the notice.
const own = event => event.stopPropagation();
function Notes({ notice }) {
  return (
    <ReleaseNotes
      rows={notice.notes} maxHeight={theme => theme.notices.notesHeight} headingSx={{ mt: 1 }}
      listProps={{ onPointerDown: own, onClick: own, sx: { touchAction: 'pan-y', overscrollBehavior: 'contain' } }}
    />
  );
}

// The list of a notice about several engines, and its status line. Names are the person's: never translated.
const STATE_TONES = { ready: 'success.light', wait: 'warning.light', error: 'error.light', off: 'text.disabled', done: 'text.secondary' };
function EngineRows({ notice }) {
  return (
    <>
      <Box component="ul" className="h5-notice-engines" sx={theme => ({ listStyle: 'none', m: 0, mt: 1, p: 0, borderTop: `1px solid ${theme.notices.row}` })}>
        {notice.rows.map(row => (
          <Box component="li" key={row.key} data-engine={row.key} sx={{ display: 'flex', alignItems: 'baseline', gap: 1, minHeight: 28, pt: 0.5, typography: 'body2' }}>
            <Box component="span" translate="no" sx={{ fontWeight: 600, flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.name}</Box>
            <Box component="span" sx={{ flex: '1 1 0', minWidth: 0, typography: 'caption', color: 'text.secondary', overflowWrap: 'anywhere' }}>{row.note}</Box>
            <Box component="span" className="h5-notice-engine-state" sx={{ flex: '0 0 auto', typography: 'caption', fontWeight: 600, color: STATE_TONES[row.tone] || 'text.secondary' }}>{row.state}</Box>
          </Box>
        ))}
      </Box>
      {notice.status ? <Typography className="h5-notice-status" variant="body2" component="div" sx={{ mt: 1, color: 'warning.light', overflowWrap: 'anywhere' }}>{notice.status}</Typography> : null}
    </>
  );
}

// Drag, tap and long press of a phone's notice. A banner of the list ('x') only goes aside. Every other one ('y' a banner, 'free' a capsule) follows the finger
// along the axis of its first movement and goes away up, left or right (down is resisted; on a banner a pull down expands it), by distance or by a quick
// flick. It springs back when it did not go far enough, or when it `stays`. The pointer is captured only once the finger passed the slop, so the buttons
// inside keep their taps; after that the click that would follow is stopped (`bind.onClickCapture`).
function useGesture({ axis = 'y', stays = false, onTap, onDismiss, onExpand }) {
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [phase, setPhase] = useState('rest'); // rest | drag | away
  const start = useRef(null);
  const swiped = useRef(false); // the last touch moved past the slop: it is no tap
  const latest = useRef({ onTap, onDismiss, onExpand });
  latest.current = { onTap, onDismiss, onExpand };
  const clearPress = () => { if (start.current && start.current.timer) { clearTimeout(start.current.timer); start.current.timer = 0; } };
  const rest = () => { setPhase('rest'); setOffset({ x: 0, y: 0 }); };
  const leave = to => {
    setPhase('away');
    if (!reduced()) setOffset(to); // reduced motion: it fades where it is
    setTimeout(() => latest.current.onDismiss(), 160);
  };
  const cancel = () => { clearPress(); start.current = null; rest(); };
  useEffect(() => () => clearPress(), []);
  // Where the finger is along x and y, from where it came down, for the speed of the let-go (`velocityOf`).
  const track = (state, event) => { state.trail.push({ t: event.timeStamp, x: event.clientX - state.x, y: event.clientY - state.y }); if (state.trail.length > 12) state.trail.shift(); };
  const bind = {
    onPointerDown: event => {
      if (event.button > 0 || phase === 'away' || (start.current && !event.isPrimary)) return; // a primary pointer replaces a gesture whose end never came
      clearPress();
      swiped.current = false;
      const state = { id: event.pointerId, x: event.clientX, y: event.clientY, along: null, used: false, timer: 0, trail: [{ t: event.timeStamp, x: 0, y: 0 }] };
      if (latest.current.onExpand) state.timer = setTimeout(() => { state.timer = 0; if (!state.along) { state.used = true; latest.current.onExpand(); } }, LONG_PRESS_MS);
      start.current = state;
    },
    onPointerMove: event => {
      const state = start.current;
      if (!state || state.id !== event.pointerId || state.used) return;
      if (event.pointerType === 'mouse' && !event.buttons) { cancel(); return; }
      const dx = event.clientX - state.x;
      const dy = event.clientY - state.y;
      if (!state.along) {
        if (Math.abs(dx) < MOVE_SLOP && Math.abs(dy) < MOVE_SLOP) return;
        state.along = axis === 'x' || Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
        swiped.current = true;
        clearPress();
        setPhase('drag');
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* a pointer that is gone */ }
      }
      track(state, event);
      if (state.along === 'x') setOffset({ x: dx, y: 0 });
      else setOffset({ x: 0, y: dy > 0 ? Math.min(dy * 0.5, 56) : dy }); // pulling down is resisted
    },
    onPointerUp: event => {
      const state = start.current;
      if (!state || state.id !== event.pointerId) return;
      clearPress();
      start.current = null;
      if (state.used) { rest(); return; }
      if (!state.along) { rest(); if (latest.current.onTap) latest.current.onTap(); return; }
      track(state, event);
      const name = state.along;
      const delta = state.trail[state.trail.length - 1][name];
      const sign = Math.sign(delta);
      const velocity = velocityOf(state.trail.map(point => ({ t: point.t, offset: point[name] })), event.timeStamp);
      const flick = axis !== 'x' && Math.abs(delta) >= SHEET_DRAG.flickMinPx && velocity * sign >= SHEET_DRAG.flick;
      if (!stays && name === 'y' && sign < 0 && (-delta > DISMISS_PX || flick)) { leave({ x: 0, y: -220 }); return; }
      if (!stays && name === 'x' && (Math.abs(delta) > (axis === 'x' ? DISMISS_PX * 2 : SIDE_PX) || flick)) { leave({ x: sign * 400, y: 0 }); return; }
      rest(); // not far enough, or it stays: it springs back
      if (name === 'y' && delta > EXPAND_PX * 2 && latest.current.onExpand) latest.current.onExpand();
    },
    onPointerCancel: cancel,
    onLostPointerCapture: event => { if (event.target === event.currentTarget && start.current && start.current.id === event.pointerId) cancel(); },
    onClickCapture: event => { if (swiped.current && event.detail) { swiped.current = false; event.preventDefault(); event.stopPropagation(); } },
  };
  const style = {
    transform: offset.x || offset.y ? `translate(${offset.x}px, ${offset.y}px)` : undefined,
    opacity: phase === 'away' ? 0 : undefined,
    pointerEvents: phase === 'away' ? 'none' : undefined,
    transition: phase === 'drag' ? 'none' : reduced() ? (phase === 'away' ? 'opacity 0.16s' : 'none') : `transform ${phase === 'away' ? 0.16 : 0.26}s cubic-bezier(0.2, 0.9, 0.3, 1.15), opacity 0.16s`,
    touchAction: axis === 'x' ? 'pan-y' : 'none', // 'none': the browser does not take the gesture (pointercancel on Android)
  };
  return { bind, style, swiped };
}

// A banner of the phone: the icon tile, the title and time, two lines of text. `expanded` shows the whole text (up to about 6 lines, then it scrolls).
function Banner({ notice, now, expanded, leaving, role, axis, onOpen, onDismiss, onExpand, className }) {
  const gesture = useGesture({ axis, stays: notice.sticky, onTap: () => onOpen(notice), onDismiss: () => onDismiss(notice.id), onExpand: () => onExpand(notice.id) });
  return (
    <Box
      className={`h5-notice h5-notice-event h5-notice-banner${notice.actions.length ? ' h5-notice-action' : ''}${className ? ` ${className}` : ''}`} data-notice-id={notice.id} data-kind={notice.kind} data-motion="keep"
      data-expanded={expanded ? 'true' : undefined} data-leaving={leaving ? 'true' : undefined} role={role} {...gesture.bind} onMouseDown={keepFocus.onMouseDown} style={gesture.style}
      onContextMenu={event => event.preventDefault()}
      // The banner goes away on the touch itself: without this the browser's compatibility mouse events (mousedown, click) would land on the page behind it
      // and take the focus from the draft box.
      onTouchEnd={event => { if (event.cancelable) event.preventDefault(); }}
      sx={theme => ({
        ...material(theme), pointerEvents: 'auto', position: 'relative', display: 'flex', gap: 1.5, alignItems: 'flex-start', p: 1.25, borderRadius: `${theme.notices.radius.banner}px`,
        userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', cursor: 'default', overflow: 'hidden', flexWrap: notice.rows || notice.notes ? 'wrap' : 'nowrap', rowGap: 0,
        animation: `${slideDown} 0.32s cubic-bezier(0.2, 0.9, 0.3, 1)`, [REDUCED]: { animation: `${fade} 0.18s` },
        '&[data-leaving="true"]': { animation: `${fadeOut} ${LEAVE_MS}ms forwards`, pointerEvents: 'none' },
      })}
    >
      <Tile notice={notice} />
      <EventText notice={notice} now={now} clamp={expanded || notice.sticky ? 0 : 2} scroll={expanded} />
      {notice.notes ? <Box sx={{ flex: '0 0 100%', minWidth: 0 }}><Notes notice={notice} /></Box> : null}
      {notice.rows ? <Box sx={{ flex: '0 0 100%', minWidth: 0 }}><EngineRows notice={notice} /></Box> : null}
    </Box>
  );
}

// The actions of an expanded banner as a grouped list of rows (46px each); a row runs its action and sends the notice away.
function ActionRows({ notice, onRun, inside = false }) {
  const rows = notice.actions.length ? notice.actions : notice.open ? [{ label: 'Open', run: notice.open }] : [];
  if (!rows.length) return null;
  return (
    <Box className="h5-notice-rows" {...keepFocus} sx={theme => ({ ...(inside ? { bgcolor: theme.notices.row } : material(theme)), pointerEvents: 'auto', mt: 1, borderRadius: `${theme.notices.radius.group}px`, overflow: 'hidden', animation: `${fade} 0.2s` })}>
      {rows.map((action, index) => (
        <ButtonBase
          key={action.id || action.label} className="h5-notice-action-button" data-action={action.id || action.label} onClick={event => { event.stopPropagation(); onRun(notice, action); }}
          sx={theme => ({
            display: 'flex', width: '100%', justifyContent: 'flex-start', minHeight: theme.notices.rowHeight, px: 2, typography: 'body1',
            ...(notice.rows ? { flexDirection: 'column', justifyContent: 'center', alignItems: 'center', textAlign: 'center', py: 0.5, typography: inside ? 'body2' : 'body1' } : null),
            ...(action.tone === 'primary' && notice.rows ? { color: 'primary.light', fontWeight: 600 } : null),
            ...(action.tone === 'danger' ? { color: 'error.light' } : null), borderTop: index ? `1px solid ${theme.notices.row}` : 0, '&:active': { bgcolor: theme.notices.row },
          })}
        >
          {action.raw ? <span translate="no">{action.label}</span> : t(action.label)}
          {action.detail ? <Box component="span" className="h5-notice-action-detail" translate="no" sx={{ typography: 'caption', color: 'text.secondary', fontWeight: 400 }}>{action.detail}</Box> : null}
        </ButtonBase>
      ))}
    </Box>
  );
}

// A card of a computer: the same content as a banner. The pointer over it shows its close button (top left) and its actions as small buttons; a click on the
// card opens what it is about.
function Card({ notice, now, leaving, role, onOpen, onDismiss, onRun }) {
  const actions = notice.actions;
  return (
    <Box
      className={`h5-notice h5-notice-event h5-notice-card${actions.length ? ' h5-notice-action' : ''}`} data-notice-id={notice.id} data-kind={notice.kind} data-motion="keep" data-leaving={leaving ? 'true' : undefined} role={role}
      onClick={() => onOpen(notice)} {...keepFocus}
      sx={theme => ({
        ...material(theme), pointerEvents: 'auto', position: 'relative', flex: '0 0 auto', p: 1.5, borderRadius: `${theme.notices.radius.card}px`, cursor: notice.open ? 'pointer' : 'default',
        animation: `${slideLeft} 0.28s cubic-bezier(0.2, 0.9, 0.3, 1)`, [REDUCED]: { animation: `${fade} 0.18s` },
        '&[data-leaving="true"]': { animation: `${fadeOut} ${LEAVE_MS}ms forwards`, pointerEvents: 'none' },
        '& .h5-notice-close': { opacity: 0 }, '&:hover .h5-notice-close, &:focus-within .h5-notice-close': { opacity: 1 },
        '& .h5-notice-buttons': { maxHeight: 0, opacity: 0, overflow: 'hidden', mt: 0, transition: 'opacity 0.15s', [REDUCED]: { transition: 'none' } }, // the room comes at once, the buttons fade in
        '&:hover .h5-notice-buttons, &:focus-within .h5-notice-buttons': { maxHeight: 40, opacity: 1, mt: 1, overflow: 'visible' },
        ...(notice.sticky ? { '& .h5-notice-buttons': { maxHeight: 40, opacity: 1, mt: 1 } } : null), // a notice that stays shows its choices at once
      })}
    >
      <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'flex-start' }}>
        <Tile notice={notice} />
        <EventText notice={notice} now={now} clamp={notice.rows ? 0 : 3} />
      </Box>
      {notice.notes ? <Notes notice={notice} /> : null}
      {/* A notice about several engines lists them, and its choices are rows with a line under each, as on a phone. */}
      {notice.rows ? <><EngineRows notice={notice} /><ActionRows notice={notice} onRun={onRun} inside /></> : null}
      {actions.length && !notice.rows ? (
        <Box className="h5-notice-buttons" sx={{ display: 'flex', gap: 1, pl: 6.5 }}>
          {actions.map(action => {
            const primary = action.tone === 'primary';
            return (
              <Button
                key={action.label} className="h5-notice-action-button" data-action={action.label} size="small" variant={primary ? 'contained' : 'text'} color={primary ? 'primary' : 'inherit'}
                onClick={event => { event.stopPropagation(); onRun(notice, action); }}
                sx={primary ? { minWidth: 0, px: 1.5, py: 0.25 } : theme => ({ minWidth: 0, px: 1.5, py: 0.25, bgcolor: theme.notices.row, borderRadius: '8px', '&:hover': { bgcolor: theme.notices.tile } })}
              >{action.raw ? <span translate="no">{action.label}</span> : t(action.label)}</Button>
            );
          })}
        </Box>
      ) : null}
      {notice.sticky ? null : (
        <IconButton
          className="h5-notice-close" size="small" aria-label={t('Close')} title={t('Close')} onClick={event => { event.stopPropagation(); onDismiss(notice.id); }}
          sx={theme => ({ ...material(theme), position: 'absolute', top: -8, left: -8, width: 22, height: 22, p: 0, color: 'text.primary', transition: 'opacity 0.12s', [REDUCED]: { transition: 'none' } })}
        ><Icon name="close" size={12} /></IconButton>
      )}
    </Box>
  );
}

// A capsule: the answer to what the person just did. One line (44px), an icon by type, at most one action inside it; two actions make it two lines with
// the actions under the text. A long info text is two lines and opens on a tap. An error is red, shows its whole text (title line and the rest), has a
// close button and stays until it is closed or a newer error takes its place.
function Capsule({ notice, leaving, role, swipe, onDismiss, onRun, onHold }) {
  const [open, setOpen] = useState(false);
  const gesture = useGesture({ axis: 'free', onDismiss: () => onDismiss(notice.id) });
  const mark = MARKS[notice.type] || MARKS.info;
  const error = notice.type === 'error';
  const actions = notice.actions;
  const long = !error && !actions.length && notice.message.length > LONG_TEXT;
  const split = error ? splitError(notice.message) : null;
  const toggle = () => { const next = !open; setOpen(next); onHold(notice.id, next); };
  // A capsule with an action (an Undo above all, "Deleting and undo" in docs/design/deleting-and-undo.md) waits while the pointer or a finger is on it
  // and while the focus is in it, so its action can be reached with the keyboard or read by a screen reader before it goes. In touch input mode every
  // capsule waits for the finger on it (it may be sweeping it away); the finger's hold ends with `pointerup`, `pointercancel` or `pointerleave`.
  const release = () => onHold(notice.id, false, 'pointer');
  const holds = actions.length || swipe ? { onPointerEnter: () => onHold(notice.id, true, 'pointer'), onPointerLeave: release } : null;
  const focusHolds = actions.length ? {
    onFocus: () => onHold(notice.id, true, 'focus'),
    onBlur: event => { if (!event.currentTarget.contains(event.relatedTarget)) onHold(notice.id, false, 'focus'); },
  } : null;
  const drag = swipe ? {
    ...gesture.bind,
    onPointerUp: event => { gesture.bind.onPointerUp(event); if (event.pointerType !== 'mouse') release(); },
    // A swipe is no tap, and nothing of it reaches the page behind (the compatibility mouse events).
    onTouchEnd: event => { if (gesture.swiped.current && event.cancelable) event.preventDefault(); },
    style: gesture.style,
  } : null;
  const text = notice.lead ? <>{t(notice.lead)} <Box component="strong" translate="no" sx={{ fontWeight: 600 }}>{notice.message}</Box></> : notice.message;
  const label = t(open ? 'Collapse this notice' : 'Show the full notice');
  const closable = error || notice.close || (long && open);
  // A second line under the text (`detail`, one line, cut with an ellipsis): the first line is 20px high, the icon stands on it and the action is centred on
  // it (its 44px tap area reaches into the padding), with 12px above and below the two lines.
  const detailed = Boolean(notice.detail) && !error;
  return (
    <Box
      className={`h5-notice h5-notice-capsule h5-notice-${notice.type}${actions.length ? ' h5-notice-action' : ''}`} data-notice-id={notice.id} data-motion="keep" data-leaving={leaving ? 'true' : undefined}
      data-expanded={open ? 'true' : undefined} role={role} {...keepFocus} {...holds} {...focusHolds} {...drag}
      onPointerCancel={event => { if (drag) drag.onPointerCancel(event); if (holds) release(); }}
      sx={theme => ({
        ...material(theme), pointerEvents: 'auto', boxSizing: 'border-box', display: 'flex', alignItems: actions.length > 1 || error || open || long || detailed ? 'flex-start' : 'center', gap: 1, minHeight: theme.notices.capsuleHeight,
        maxWidth: 'min(560px, calc(100vw - 16px))', width: 'fit-content', px: 1.75, py: detailed ? 1.5 : actions.length > 1 || error || long ? 0.75 : 0, borderRadius: `${theme.notices.radius.capsule}px`, typography: 'body2', overflowWrap: 'anywhere',
        animation: `${popIn} 0.26s cubic-bezier(0.2, 0.9, 0.3, 1)`, [REDUCED]: { animation: `${fade} 0.18s` },
        '&[data-leaving="true"]': { animation: `${fadeOut} ${LEAVE_MS}ms forwards`, pointerEvents: 'none' },
      })}
    >
      <Box aria-hidden="true" sx={{ flex: '0 0 auto', display: 'flex', color: mark.color, mt: !detailed && (actions.length > 1 || error || long) ? '5px' : 0, ...(detailed ? { height: 20, alignItems: 'center' } : null) }}><Icon name={mark.icon} size={20} /></Box>
      <Box sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.5, justifyContent: 'center' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, ...(detailed && actions.length < 2 && !notice.wrap ? { height: 20 } : null) }}>
          {error ? (
            <Box className="h5-notice-message" sx={{ flex: '1 1 auto', minWidth: 0, py: 0.25 }}>
              <Typography variant="subtitle2" component="div" sx={{ fontWeight: 600 }}>{split.title}</Typography>
              {/* The words of the whole message stay in the text (": " between the lines, out of sight), so a screen reader and a copy read it as one. */}
              {split.detail ? <><Box component="span" sx={HIDDEN}>{': '}</Box><Typography variant="body2" component="div" color="text.secondary">{split.detail}</Typography></> : null}
            </Box>
          ) : long ? (
            <ButtonBase
              component="button" type="button" aria-expanded={open} aria-label={label} title={label} onClick={toggle} className="h5-notice-message"
              sx={{ flex: '1 1 auto', minWidth: 0, display: 'block', textAlign: 'left', typography: 'body2', borderRadius: 1, ...(open ? null : { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden' }) }}
            >{text}</ButtonBase>
          ) : (
            <Box className="h5-notice-message" sx={{ flex: '1 1 auto', minWidth: 0, ...(actions.length > 1 ? null : notice.wrap ? { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden', py: 0.75 } : { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }) }}>{text}</Box>
          )}
          {actions.length === 1 ? <CapsuleAction notice={notice} action={actions[0]} onRun={onRun} /> : null}
        </Box>
        {notice.detail ? <Box className="h5-notice-detail" sx={{ typography: 'caption', color: 'text.secondary', ...(detailed ? { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } : null) }}>{t(notice.detail)}</Box> : null}
        {actions.length > 1 ? <Box sx={{ display: 'flex', gap: 0.5, ml: -1 }}>{actions.map(action => <CapsuleAction key={action.label} notice={notice} action={action} onRun={onRun} />)}</Box> : null}
      </Box>
      {closable ? (
        <IconButton className="h5-notice-close" size="small" color="inherit" aria-label={t('Close')} title={t('Close')} onClick={() => onDismiss(notice.id)} sx={{ flex: '0 0 auto', mt: '-2px', mr: -0.75, [TOUCH]: { width: 44, height: 44, my: -1.25 } }}><Icon name="close" size={16} /></IconButton>
      ) : null}
    </Box>
  );
}
function CapsuleAction({ notice, action, onRun }) {
  return (
    <Button className="h5-notice-action-button" data-action={action.label} size="small" color="primary" onClick={() => onRun(notice, action)} sx={{ flex: '0 0 auto', minWidth: 0, px: 1, fontWeight: 600, '&:hover': { bgcolor: 'transparent' }, [TOUCH]: { minWidth: 44 } }}>{action.raw ? <span translate="no">{action.label}</span> : t(action.label)}</Button>
  );
}

// The stack pill: "N more" under the newest banner of a phone, "N notices" under the cards of a computer.
const PILL = theme => ({ ...material(theme), pointerEvents: 'auto', alignSelf: 'center', minHeight: 26, px: 1.5, borderRadius: '13px', typography: 'caption', fontWeight: 600, [TOUCH]: { minHeight: 44, px: 2 } });

// An open layer of the page (a dialog, a menu, a sheet, the T-Attention panel, Settings, Learn): Escape belongs to it, not to a notice.
function layerOpen(ui) {
  const state = ui.get();
  if ((state.attention && state.attention.open) || state.settingsOpen || isApp(state, 'learn') || state.menu || state.confirm || state.taskDialog || state.switcher || state.copyText) return true;
  return [...document.body.children].some(el => el.classList && el.classList.contains('MuiModal-root') && !el.classList.contains('MuiModal-hidden'));
}

// Where the notices may start: below the app bar of the top open full-screen layer (a full-screen dialog or a top sheet with a bar: Settings, the
// T-Attention edit view, Learn, the file and picture viewers, the copy view ...), so that a banner, a card or a capsule that stays (an error) never covers its
// close button; the same rule on a phone and on a computer. One rule for every layer, read from the page: the topmost open modal whose paper is a full-screen
// dialog or a top sheet, and the bottom of its bar (`.MuiAppBar-root`, or a marked bar `[data-layer-bar]`, e.g. the floating close of the picture viewer).
// 0 when no such layer is open.
export function layerBar() {
  const modals = [...document.body.children].filter(el => el.classList && el.classList.contains('MuiModal-root') && !el.classList.contains('MuiModal-hidden'));
  for (let index = modals.length - 1; index >= 0; index -= 1) {
    const paper = modals[index].querySelector('.MuiDialog-paperFullScreen, .MuiDrawer-anchorTop > .MuiDrawer-paper'); // MUI 9 gives a top Drawer's paper no `paperAnchorTop` class; the class of the root names the side
    if (!paper) continue;
    return paper.querySelector('.MuiAppBar-root, [data-layer-bar]') || null;
  }
  return null;
}
// Where the bar is at rest: its layout offsets, which a transform does not move, so the notices make room at once while the layer is still coming down.
export function layerBarBottom() {
  const bar = layerBar();
  if (!bar || !bar.offsetHeight) return 0;
  let bottom = bar.offsetHeight;
  for (let node = bar; node; node = node.offsetParent) bottom += node.offsetTop;
  return Math.max(0, Math.round(bottom));
}

// The notices are drawn in a container of their own in <body>, not inside #h5-root: MUI marks every other child of <body> `aria-hidden` while a modal is open
// (ModalManager), which would silence a notice that appears over a dialog. MUI has no "leave this alone" marker, so the container takes the attribute off
// again at once (a MutationObserver: the tree is never left hidden for longer than the microtask) and the notices stay in the accessibility tree.
// The container also carries the custom property `--h5-notice-bar` (px: the bottom of the layer bar, 0 when there is none), which the notices use for
// their top edge, so a bar that opens or closes moves them in the same frame, without waiting for a React render.
let host = null;
function noticeHost() {
  if (host && host.isConnected) return host;
  host = document.createElement('div');
  host.id = 'h5-notices-host';
  host.style.setProperty('--h5-notice-bar', '0px');
  document.body.appendChild(host);
  if (typeof MutationObserver === 'function') {
    new MutationObserver(() => { if (host.hasAttribute('aria-hidden')) host.removeAttribute('aria-hidden'); }).observe(host, { attributes: true, attributeFilter: ['aria-hidden'] });
  }
  return host;
}

// Follows the layer bar by observing instead of polling: the modals the page mounts in <body> (a childList observer on <body>), what changes inside each
// of them (a layer's content mounts a moment after its root), the size of the bar and its paper (ResizeObserver), the end of a transition or animation
// (a layer that slides in), and the window size. Every change is measured at once, in the observer callback, before the next paint, and written to the
// container's custom property. Without these observers the old poll (250 ms) is the fallback. Returns the bar bottom for the `data-below-bar` mark.
function useLayerBar() {
  const [bottom, setBottom] = useState(0);
  useEffect(() => {
    const target = noticeHost();
    const modalObservers = new Map(); // a modal root of <body> -> the observer of what changes inside it
    let watched = null; // the bar and its paper that the ResizeObserver follows
    let resizer = null;
    let last = -1;
    const measure = () => {
      const bar = layerBar();
      const next = bar ? layerBarBottom() : 0;
      if (resizer && bar !== watched) {
        resizer.disconnect();
        watched = bar;
        if (bar) { resizer.observe(bar); if (bar.parentElement) resizer.observe(bar.parentElement); }
      }
      if (next === last) return;
      last = next;
      target.style.setProperty('--h5-notice-bar', `${next}px`);
      setBottom(next);
    };
    const watchModal = el => {
      if (modalObservers.has(el) || typeof MutationObserver !== 'function') return;
      const inner = new MutationObserver(measure);
      inner.observe(el, { childList: true, subtree: true });
      modalObservers.set(el, inner);
    };
    const isModal = node => node.nodeType === 1 && node.classList.contains('MuiModal-root');
    const unwatchGone = () => { for (const [el, inner] of [...modalObservers]) if (!el.isConnected) { inner.disconnect(); modalObservers.delete(el); } };
    let bodyObserver = null;
    let timer = 0;
    const events = ['transitionend', 'animationend', 'transitioncancel'];
    if (typeof MutationObserver === 'function' && typeof ResizeObserver === 'function') {
      resizer = new ResizeObserver(measure);
      bodyObserver = new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) if (isModal(node)) watchModal(node);
        unwatchGone();
        measure();
      });
      bodyObserver.observe(document.body, { childList: true });
      for (const el of document.body.children) if (isModal(el)) watchModal(el);
      for (const name of events) document.addEventListener(name, measure, true);
    } else timer = setInterval(measure, 250); // no observers in this browser: a cheap poll, only while the notices exist
    measure();
    window.addEventListener('resize', measure);
    return () => {
      if (timer) clearInterval(timer);
      if (bodyObserver) bodyObserver.disconnect();
      if (resizer) resizer.disconnect();
      for (const inner of modalObservers.values()) inner.disconnect();
      for (const name of events) document.removeEventListener(name, measure, true);
      window.removeEventListener('resize', measure);
      target.style.setProperty('--h5-notice-bar', '0px');
    };
  }, []);
  return bottom;
}

export function Notice({ state, ui }) {
  const list = state.notices || [];
  const touch = state.input === 'touch';
  const barBottom = useLayerBar(); // always, so a notice that appears over a layer already starts below its bar
  const mode = touch ? 'touch' : 'pointer';
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [leaving, setLeaving] = useState(() => new Set());
  const [expandedId, setExpandedId] = useState(null); // the banner of a phone that is open
  const [listOpen, setListOpen] = useState(false); // the stack opened to the whole list
  const announced = useRef(new Set());
  const claim = id => { if (announced.current.has(id)) return false; announced.current.add(id); return true; };
  const shape = useMemo(() => layout(list), [list]);
  const now = useNow(shape.events.length > 0);

  // Take a notice away with its exit animation.
  const leave = useRef(null);
  leave.current = id => {
    timers.current.forget(id);
    setLeaving(before => new Set([...before, id]));
    setTimeout(() => { setLeaving(before => { const next = new Set(before); next.delete(id); return next; }); ui.dismissNotice(id); }, reduced() ? 0 : LEAVE_MS);
  };
  const timers = useRef(null);
  if (!timers.current) timers.current = createTimers({ onExpire: id => leave.current(id), msOf: notice => durationFor(notice, modeRef.current) });
  useEffect(() => { timers.current.sync(list); }, [list]);
  useEffect(() => () => timers.current.clear(), []);
  useEffect(() => { if (expandedId !== null && !list.some(entry => entry.id === expandedId)) setExpandedId(null); }, [list, expandedId]);
  useEffect(() => { if (listOpen && shape.events.length < 2) setListOpen(false); }, [listOpen, shape.events.length]);
  // An open banner or list holds the timers; so does the pointer over the cards of a computer.
  useEffect(() => { if (expandedId !== null) { timers.current.hold(expandedId, 'expanded'); return () => timers.current.release(expandedId, 'expanded'); } return undefined; }, [expandedId]);
  useEffect(() => { if (listOpen) { timers.current.holdAll('list'); return () => timers.current.releaseAll('list'); } return undefined; }, [listOpen]);
  // The holds of the pointer and of the focus end with what held them. A card that leaves while the pointer is over it (its close button or an
  // action was clicked) gets no mouseleave from the browser, and a focused button that is removed gets no blur: without this check the hold
  // would stay and no later notice would ever leave by itself. Checked after every change of the list, and on the next move of the pointer.
  const cardsRef = useRef(null);
  const pointerAt = useRef(null);
  const settleHolds = useRef(null);
  settleHolds.current = () => {
    const node = cardsRef.current;
    const at = pointerAt.current;
    const under = node && at ? document.elementFromPoint(at.x, at.y) : null;
    if (!under || !node.contains(under)) { pointerAt.current = null; timers.current.releaseAll('pointer'); }
    if (!node || !node.contains(document.activeElement)) timers.current.releaseAll('focus');
  };
  useEffect(() => { settleHolds.current(); }, [list, leaving, listOpen]);
  useEffect(() => {
    const onMove = event => {
      if (!pointerAt.current) return;
      const node = cardsRef.current;
      if (node && event.target instanceof Node && node.contains(event.target)) pointerAt.current = { x: event.clientX, y: event.clientY };
      else { pointerAt.current = null; timers.current.releaseAll('pointer'); }
    };
    document.addEventListener('mousemove', onMove, true);
    return () => document.removeEventListener('mousemove', onMove, true);
  }, []);

  // `dismiss` folds an open banner and takes the notice away; a notice that stays (`sticky`) leaves only through one of its actions (`run`).
  const sticky = id => list.some(entry => entry.id === id && entry.sticky);
  const gone = id => { if (expandedId === id) setExpandedId(null); leave.current(id); };
  const dismiss = id => { if (!sticky(id)) gone(id); else if (expandedId === id) setExpandedId(null); };
  const open = notice => { if (notice.open) { dismiss(notice.id); notice.open(); } else if (touch) setExpandedId(notice.id); else dismiss(notice.id); };
  const run = (notice, action) => { if (!notice.rows) gone(notice.id); action.run(); };
  // A capsule's holds (`why`: 'open', 'pointer', 'focus') belong to that notice and end with it (the timers forget a notice that left the list).
  const hold = (id, on, why = 'open') => { if (on) timers.current.hold(id, `capsule-${why}`); else timers.current.release(id, `capsule-${why}`); };

  // Escape closes the list, else the newest notice, when no dialog, menu or sheet is open and nothing else took the key.
  useEffect(() => {
    const onKey = event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || layerOpen(ui)) return;
      const current = ui.get().notices || [];
      if (!current.length) return;
      if (listOpen) { setListOpen(false); return; }
      const target = newest(current.filter(entry => !entry.sticky));
      if (expandedId !== null || target) dismiss(expandedId !== null ? expandedId : target.id);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  // Back on a phone closes the opened banner or the list, as a tap on the dim does.
  useBackSurface(touch && (listOpen || expandedId !== null), () => { if (expandedId !== null) dismiss(expandedId); else setListOpen(false); });
  if (!list.length) return null;
  const isLeaving = id => leaving.has(id);
  const capsules = shape.capsules.map(notice => <CapsuleHost key={notice.id} notice={notice} swipe={touch} leaving={isLeaving(notice.id)} claim={claim} onDismiss={dismiss} onRun={run} onHold={hold} />);
  const root = { position: 'fixed', zIndex: theme => theme.zIndex.snackbar, pointerEvents: 'none', display: 'flex', flexDirection: 'column' };

  if (touch) {
    const top = shape.top;
    const expanded = top && expandedId === top.id ? top : shape.events.find(entry => entry.id === expandedId) || null;
    const dim = expanded || listOpen;
    return createPortal(
      <>
        {dim ? <Box className="h5-notice-dim" onClick={() => { if (expanded) dismiss(expanded.id); else setListOpen(false); }} {...keepFocus} sx={theme => ({ position: 'fixed', inset: 0, zIndex: theme.zIndex.snackbar, bgcolor: theme.notices.dim, pointerEvents: 'auto', animation: `${fade} 0.2s` })} /> : null}
        <Box className="h5-notices h5-notices-touch" data-no-edge-swipe sx={theme => ({ ...root, zIndex: theme.zIndex.snackbar + 1, top: `max(env(safe-area-inset-top) + 8px, ${BAR} + 8px)`, left: 8, right: 8, alignItems: 'center', gap: 1, maxHeight: `calc(100dvh - max(env(safe-area-inset-top), ${BAR}) - 16px)`, [DRAWER_OPEN]: { left: RAIL_CLEAR } })} data-below-bar={barBottom ? 'true' : undefined}>
          {listOpen ? (
            <Box className="h5-notice-list" sx={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 1, overflowY: 'auto', overscrollBehavior: 'contain', pointerEvents: 'none', touchAction: 'pan-y', minHeight: 0 }}>
              <ButtonBase className="h5-notice-less" onClick={() => setListOpen(false)} {...keepFocus} sx={PILL}>{t('Show less')}</ButtonBase>
              {shape.events.map(notice => <Banner key={notice.id} notice={notice} now={now} axis="x" expanded={false} leaving={isLeaving(notice.id)} role={undefined} onOpen={open} onDismiss={dismiss} onExpand={id => { setListOpen(false); setExpandedId(id); }} />)}
            </Box>
          ) : top ? (
            <Box sx={{ position: 'relative', width: '100%', isolation: 'isolate' }}>
              <BannerHost key={(expanded || top).id} notice={expanded || top} now={now} expanded={Boolean(expanded)} leaving={isLeaving((expanded || top).id)} claim={claim} onOpen={open} onDismiss={dismiss} onExpand={id => setExpandedId(id)} />
              {/* A notice that stays shows its choices at once, as its card does on a computer. */}
              {expanded || top.sticky ? <ActionRows notice={expanded || top} onRun={run} /> : null}
              {!expanded && !top.sticky ? shape.behind.map((notice, index) => (
                <Box key={notice.id} className="h5-notice-edge" aria-hidden="true" sx={theme => ({ ...material(theme), position: 'absolute', zIndex: -1 - index, left: 12 * (index + 1), right: 12 * (index + 1), bottom: -7 * (index + 1), height: 40, borderRadius: `${theme.notices.radius.banner}px`, opacity: 1 - 0.25 * index })} />
              )) : null}
            </Box>
          ) : null}
          {!listOpen && !expanded && shape.more > 0 ? (
            <ButtonBase className="h5-notice-more" onClick={() => setListOpen(true)} {...keepFocus} sx={theme => ({ ...PILL(theme), mt: `${shape.behind.length * 7}px` })}>{t('{1} more').replace('{1}', String(shape.more))}</ButtonBase>
          ) : null}
          {!listOpen ? capsules : null}
        </Box>
      </>,
      noticeHost(),
    );
  }

  // A computer: cards at the top right under the header, capsules at the top centre.
  const cards = listOpen ? shape.events : shape.cards;
  return createPortal(
    <>
      <Box ref={cardsRef} className="h5-notices h5-notices-cards" onMouseEnter={event => { pointerAt.current = { x: event.clientX, y: event.clientY }; timers.current.holdAll('pointer'); }} onMouseLeave={() => { pointerAt.current = null; timers.current.releaseAll('pointer'); }} onFocus={() => timers.current.holdAll('focus')} onBlur={() => timers.current.releaseAll('focus')}
        data-below-bar={barBottom ? 'true' : undefined} sx={theme => ({ ...root, top: `max(64px, ${BAR} + 8px)`, right: 16, width: theme.notices.cardWidth, maxWidth: 'calc(100vw - 32px)', gap: 1, maxHeight: `calc(100dvh - max(64px, ${BAR} + 8px) - 16px)`, ...(listOpen ? { overflowY: 'auto', pr: 1, pl: 1, mr: -1, ml: -1, pt: 1, mt: -1, pointerEvents: 'none' } : null) })}>
        {listOpen ? (
          <Box className="h5-notice-listhead" sx={{ pointerEvents: 'auto', display: 'flex', alignItems: 'center', gap: 1, px: 0.5 }}>
            <Typography variant="subtitle2" sx={{ flex: '1 1 auto', fontWeight: 600 }}>{t('{1} notices').replace('{1}', String(shape.events.length))}</Typography>
            <ButtonBase className="h5-notice-less" onClick={() => setListOpen(false)} {...keepFocus} sx={PILL}>{t('Show less')}</ButtonBase>
            <ButtonBase className="h5-notice-clear" onClick={() => { setListOpen(false); for (const entry of shape.events) if (!entry.sticky) leave.current(entry.id); }} {...keepFocus} sx={PILL}>{t('Clear all')}</ButtonBase>
          </Box>
        ) : null}
        {cards.map(notice => <CardHost key={notice.id} notice={notice} now={now} leaving={isLeaving(notice.id)} claim={claim} onOpen={open} onDismiss={dismiss} onRun={run} />)}
        {!listOpen && shape.folded > 0 ? <ButtonBase className="h5-notice-more" onClick={() => setListOpen(true)} {...keepFocus} sx={PILL}>{t('{1} notices').replace('{1}', String(shape.events.length))}</ButtonBase> : null}
      </Box>
      {capsules.length ? <Box className="h5-notices h5-notices-capsules" data-below-bar={barBottom ? 'true' : undefined} sx={theme => ({ ...root, top: `max(12px, ${BAR} + 8px)`, left: '50%', transform: 'translateX(-50%)', alignItems: 'center', gap: 1, zIndex: theme.zIndex.snackbar + 1, [DRAWER_OPEN]: { left: `calc(50% + ${RAIL_CLEAR / 2 - 4}px)`, maxWidth: `calc(100vw - ${RAIL_CLEAR + 8}px)` } })}>{capsules}</Box> : null}
    </>,
    noticeHost(),
  );
}

// The announcement of a notice is claimed once, when it first draws: a notice that draws again (the list opens, a stack folds) is silent.
function useLive(claim, notice) {
  const [live] = useState(() => claim(notice.id));
  return live ? roleOf(notice) : undefined;
}
function BannerHost(props) { const role = useLive(props.claim, props.notice); return <Banner {...props} role={role} axis="y" />; }
function CardHost(props) { const role = useLive(props.claim, props.notice); return <Card {...props} role={role} />; }
function CapsuleHost(props) { const role = useLive(props.claim, props.notice); return <Capsule {...props} role={role} />; }
