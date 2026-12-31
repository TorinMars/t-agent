// The Recent row: the last row of the session page in touch input mode, one flat rounded tile for every recent session ("Recent row" in
// docs/design/session-switcher.md). A tap shows the session and brings up the keyboard its input normally takes; a hold records speech and sends the words
// to that session without switching to it, a drag up on the row pulls the sheet with the names out of it. The tiles stand in the order of the Recent list and slide to new places (row-motion.mjs), never under a finger.
// The rules of the tiles' text are recent-row.mjs, the delivery recent-voice.mjs.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Paper from '@mui/material/Paper';
import Portal from '@mui/material/Portal';
import Typography from '@mui/material/Typography';
import { alpha, useTheme } from '@mui/material/styles';
import { Reveal, api, errorText, keep, t, tfill, confirmAsk } from './common.jsx';
import { createRecorder } from './assignee-voice.mjs';
import { blockEnabled, blockOpen, foldOf } from './input-block-state.mjs';
import { recentRows } from './recent-rows.mjs';
import { safeFoot } from './theme.mjs';
import { recentKey } from './recent-sessions.mjs';
import { claimPull, createPull, releasePull, tileLabels, voiceTarget } from './recent-row.mjs';
import { useRowMotion } from './row-motion.mjs';
import { sendSpoken } from './recent-voice.mjs';
import { spokenForSending } from './send-first.mjs';
import { velocityOf } from './sheet-drag.mjs';
import { columnStatus } from './session-state.mjs';
import { openIn, quietWord, sessionLook } from './session-look.mjs';
import { TileState } from './SessionIndicator.jsx';
import { STATE_WORDS } from './TaskDrawer.jsx';
import { kindName } from './session-kind.mjs';
import { useStoreKeys } from './use-store.mjs';

const KEYS = ['recent', 'shownTarget', 'taskList', 'terminalActivity', 'terminalLive', 'attention', 'input', 'sources', 'softKeyboard'];
const NO_TASKS = [];
// The numbers given to tiles that read the same, kept while the page is open (no storage): also over the row being gone for a moment.
const numbers = new Map();
const AFTER_MS = 150; // how long after the finger, the scroll or the recording has ended a waiting order is applied
const SETTLE_MS = 2500; // how long the session tapped may take to show its input before it gets the terminal's keyboard
const field = () => document.getElementById('h5-translate-input');
const usable = node => Boolean(node && node.getClientRects().length && node.offsetWidth > 1 && getComputedStyle(node).visibility !== 'hidden');
const focusField = () => { const node = field(); if (usable(node) && document.activeElement !== node) node.focus({ preventScroll: true }); };

// Gives the shown session the keyboard its input normally takes when it is tapped: the system keyboard in the field of a chat and of the row over the
// prompt, the terminal's own keyboard where that is folded or a program has the prompt's place. It looks until the input is there (or the person touches
// something else). -> stop()
function settleKeyboard(ui, row, chat) {
  const started = performance.now();
  let timer = 0;
  const stop = () => { clearTimeout(timer); document.removeEventListener('pointerdown', stop, true); };
  const look = () => {
    const state = ui.get();
    const shown = state.shownTarget;
    const here = Boolean(shown) && shown.sourceKey === row.sourceKey && String(shown.taskId) === row.taskId && String(shown.terminalId) === row.terminalId;
    const bar = document.getElementById('h5-bottom');
    const block = bar && bar.getAttribute('data-block');
    const ready = here && (chat ? Boolean(state.chat) : block === 'open' || block === 'collapsed' || (!blockEnabled() && !state.chat));
    if (!ready && performance.now() - started < SETTLE_MS) { timer = setTimeout(look, 60); return; }
    stop();
    if (!here) return;
    if (chat || block === 'open' || (!blockEnabled() && !state.chat)) focusField();
    else if (!columnStatus({ target: shown }, { activity: state.terminalActivity }).kind && ui.actions.rowKeyboard) ui.actions.rowKeyboard('terminal');
  };
  document.addEventListener('pointerdown', stop, true);
  timer = setTimeout(look, 0);
  return stop;
}

function useRows(state) {
  const tasks = (state.taskList && state.taskList.tasks) || NO_TASKS;
  const items = state.attention && state.attention.items;
  return useMemo(() => recentRows(state.recent || [], {
    shown: state.shownTarget, tasks,
    statusOf: entry => columnStatus({ target: entry }, { activity: state.terminalActivity, items }).state,
    openOf: entry => openIn((state.terminalLive || {})[entry.sourceKey], entry.taskId, entry.terminalId),
  }), [state.recent, state.shownTarget, tasks, state.terminalActivity, state.terminalLive, items]);
}

function Tile({ row, label, held, handlers }) {
  const look = sessionLook(row);
  const state = t(row.offline ? 'Offline' : row.status === 'idle' ? quietWord(look) : STATE_WORDS[row.status] || 'Idle');
  const words = [row.named ? row.name : t(row.name), row.taskTitle, row.device && !row.device.local ? row.device.name || row.device.label : '', state, row.current ? t('Current') : ''].filter(Boolean).join(', ');
  return (
    <ButtonBase
      className="h5-recent-tile" data-key={row.key} data-terminal={row.terminalId} data-status={row.status} data-current={row.current ? 'true' : undefined} data-held={held ? 'true' : undefined}
      aria-current={row.current ? 'true' : undefined} aria-label={words} title={words} {...handlers}
      disableRipple // a ripple fills the whole tap area, a taller box than the tile
      sx={theme => ({
        position: 'relative', flex: '0 0 auto', px: `${theme.recentRow.gap / 2}px`, height: theme.recentRow.height,
        '&.Mui-focusVisible .h5-recent-face': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: 2 },
        // Passing over the others on its way to the front (row-motion.mjs): the same colour, but nothing shows through.
        '&[data-front] > span.h5-recent-face': { backgroundColor: theme.palette.background.default, backgroundImage: `linear-gradient(${theme.palette.action.hover}, ${theme.palette.action.hover})` },
        '&::after': row.current ? { content: '""', position: 'absolute', bottom: 0, left: theme.recentRow.gap / 2, right: theme.recentRow.gap / 2, height: theme.recentRow.bar, bgcolor: theme.palette.primary.main } : undefined,
      })}
    >
      <Box component="span" className="h5-recent-face" translate="no"
        sx={theme => {
          const { tile, width, inline, radius, line, font, weight } = theme.recentRow;
          return {
            position: 'relative', boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'center', height: tile, minWidth: width, px: `${inline}px`,
            // The border is the divider's while the session has no state to show; a state's border takes its place (`.h5-ind`, public/css/h5.css).
            border: `${line}px solid`, borderColor: look && look !== 'off' ? 'transparent' : 'divider', borderRadius: radius,
            bgcolor: row.current ? 'action.hover' : 'transparent', color: row.current ? 'text.primary' : 'text.secondary',
            fontSize: font, fontWeight: weight, lineHeight: 1, whiteSpace: 'nowrap',
            '& .h5-ind': { inset: -line, borderRadius: radius },
            '& .h5-ind[data-look="open"], & .h5-ind[data-look="need"]': { borderWidth: line },
            '& .h5-ind[data-look="run"]': { padding: `${line}px` },
            // Only open and not the current one: the green is faded here, so that running and waiting stand out. This row only.
            ...(row.current ? null : { '& .h5-ind[data-look="open"]': { borderColor: alpha(theme.sessionState.open, theme.recentRow.openFade) } }),
            '.h5-recent-tile:active &': { bgcolor: 'action.selected' },
            ...(held ? { boxShadow: `0 0 0 3px ${theme.palette.primary.main}` } : null),
          };
        }}
      >
        <Box component="span" className="h5-recent-label">{label}</Box>
        <TileState look={look} />
      </Box>
    </ButtonBase>
  );
}

// The listening box over the row, in the look of the assignees' (AttentionAssignees.jsx).
function Listening({ voice }) {
  const theme = useTheme();
  const [now, setNow] = useState(() => Date.now());
  const since = voice ? voice.since : 0;
  useEffect(() => {
    if (!since) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [since]);
  const seconds = voice && since ? Math.max(0, Math.floor((now - since) / 1000)) : 0;
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const width = theme.recentRow.box;
  const left = voice ? Math.max(8, Math.min(window.innerWidth - width - 8, voice.rect.left + voice.rect.width / 2 - width / 2)) : 0;
  return (
    <Portal>
      <Reveal in={Boolean(voice)} unmountOnExit={false} sx={{ position: 'fixed', zIndex: theme.zIndex.tooltip, pointerEvents: 'none', left, width, bottom: voice ? window.innerHeight - voice.rect.top + 8 : 0 }}>
        {voice ? (
          <Paper id="h5-recent-listening" role="status" elevation={8} data-cancel={voice.cancel ? 'true' : undefined} sx={{ px: 2, py: 1.5, textAlign: 'center' }}>
            <Typography variant="subtitle1" component="p" translate="no" noWrap>{voice.name}</Typography>
            {voice.task ? <Typography variant="caption" component="p" color="text.secondary" noWrap>{tfill('Task: {1}', keep(voice.task))}</Typography> : null}
            <Typography variant="h6" component="p" className="h5-recent-timer" sx={{ fontVariantNumeric: 'tabular-nums', color: since ? 'primary.light' : 'text.disabled' }}>{tfill('Listening · {1}', clock)}</Typography>
            <Typography variant="caption" component="p" sx={{ color: voice.cancel ? 'error.light' : 'text.secondary' }}>
              {voice.sending ? t('Sending\u2026') : voice.cancel ? t('Release to cancel') : t('Release to send · slide away to cancel')}
            </Typography>
          </Paper>
        ) : null}
      </Reveal>
    </Portal>
  );
}

export function RecentStrip({ ui }) {
  const state = useStoreKeys(ui, KEYS);
  const theme = useTheme();
  const sizes = theme.recentRow;
  const rows = useRows(state);
  const [voice, setVoice] = useState(null); // { key, name, task, rect, since, cancel, sending }
  const voiceRef = useRef(null);
  const down = useRef(''); // the key of the tile the finger came down on
  const press = useRef(null);
  const swipe = useRef(null); // a finger that came down on the row and may pull the sheet up: { id, x, y, samples, pull?, origin? }
  const suppress = useRef(false); // the click after a hold or a scroll is not a tap
  const recorder = useRef(undefined);
  const settling = useRef(() => {});
  const strip = useRef(null);
  const show = next => { const was = voiceRef.current; voiceRef.current = next; setVoice(next); if (!was !== !next) settle(); };
  // The height of the row, for the keyboard that lies in the bar above it (Terminal.jsx `OSK_INLINE`).
  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--h5-recent-h', `${sizes.height + 1}px`);
    return () => { document.documentElement.style.removeProperty('--h5-recent-h'); };
  }, [sizes.height]);

  // The tiles stand in the order of the list (the shown session first, then the others, most recently used first), except while a finger is on the row,
  // while it scrolls or while a recording is shown: the order they had stays, and the new one is applied once afterwards ("Order" in "Recent row").
  const [, redraw] = useState(0);
  const busy = useRef({ finger: false, scrolled: false, fling: false, flingTimer: 0 });
  const hold = useRef({ on: false, keys: [], wanted: [], timer: 0 });
  const known = useRef(new Map()); // the last data of every tile: one that is gone while the order is held stays until the end
  const wanted = rows.map(row => row.key);
  hold.current.wanted = wanted;
  if (!hold.current.on) hold.current.keys = wanted;
  for (const row of rows) known.current.set(row.key, row);
  const byKey = new Map(rows.map(row => [row.key, row]));
  const listed = hold.current.keys.map(key => byKey.get(key) || known.current.get(key)).filter(Boolean);
  const labels = tileLabels(listed.map(row => ({ key: row.key, name: row.named ? row.name : t(row.name) || kindName(row), taskTitle: row.taskTitle })), numbers);
  const currentKey = (rows.find(row => row.current) || {}).key || '';

  const release = () => {
    const held = hold.current;
    clearTimeout(held.timer);
    if (!held.on) return;
    held.on = false;
    if (held.keys.join('\n') !== held.wanted.join('\n')) redraw(count => count + 1);
  };
  // Called whenever the finger, the fling, the press or the recording changes.
  const settle = (delay = AFTER_MS) => {
    const held = hold.current;
    const now = busy.current;
    clearTimeout(held.timer);
    if (now.finger || now.fling || press.current || voiceRef.current) { held.on = true; return; }
    if (!held.on) return;
    if (!delay || held.keys.join('\n') === held.wanted.join('\n')) release();
    else held.timer = setTimeout(release, delay);
  };
  const flingOn = () => {
    const now = busy.current;
    clearTimeout(now.flingTimer);
    now.fling = true;
    now.flingTimer = setTimeout(() => { now.fling = false; settle(0); }, AFTER_MS);
  };
  const touched = event => {
    const node = event.currentTarget;
    const now = busy.current;
    const down = [...event.touches].some(touch => node.contains(touch.target));
    if (down && !now.finger) now.scrolled = false;
    now.finger = down;
    if (!down && now.scrolled) flingOn(); // the row goes on by itself after a swipe
    settle();
  };
  useEffect(() => () => { clearTimeout(hold.current.timer); clearTimeout(busy.current.flingTimer); }, []);

  const motion = useRowMotion(strip, { current: currentKey });
  // A rotated or resized page keeps the current tile in view.
  useEffect(() => {
    const box = strip.current;
    if (!box || typeof ResizeObserver !== 'function') return undefined;
    let width = box.clientWidth;
    const observer = new ResizeObserver(() => {
      const node = box.querySelector('[data-current]');
      if (!node || box.clientWidth === width) return;
      width = box.clientWidth;
      const left = node.offsetLeft;
      const most = Math.max(0, left - sizes.pad + sizes.gap / 2);
      const least = left + node.offsetWidth + sizes.pad - sizes.gap / 2 - width;
      if (box.scrollLeft > most) box.scrollLeft = most;
      if (box.scrollLeft < least) box.scrollLeft = least;
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // While a hold records or a pull is under way, the finger must not scroll the row or the page.
  useEffect(() => {
    const box = strip.current && strip.current.parentElement;
    if (!box) return undefined;
    const keepStill = event => {
      const from = swipe.current;
      const touch = event.touches[0];
      const upward = from && touch && from.y - touch.clientY > Math.abs(touch.clientX - from.x);
      if (((press.current && press.current.recording) || upward || (from && from.pull)) && event.cancelable) event.preventDefault();
    };
    box.addEventListener('touchmove', keepStill, { passive: false });
    return () => box.removeEventListener('touchmove', keepStill);
  }, []);

  const setUp = () => ui.actions.openSettings('translation');
  const recorderNow = () => {
    if (recorder.current === undefined) {
      recorder.current = createRecorder({ id: 'h5-recent-voice' });
      if (recorder.current) {
        recorder.current.onFail(detail => {
          press.current = null;
          show(null);
          ui.notify(t(detail.message || 'Voice input failed'), 'error', detail.notConfigured ? { action: { label: 'Set up', run: setUp } } : undefined);
        });
      }
    }
    return recorder.current;
  };
  const nameOf = row => (row.named ? row.name : t(row.name));

  const startVoice = () => {
    const held = press.current;
    if (!held) return;
    suppress.current = true;
    swipe.current = null; // a hold is under way: moving up is its "slide away", not the swipe
    const { row } = held;
    if (row.agent !== 'claude') { ui.notify(t('Voice goes to agent sessions only'), 'info'); return; }
    const mic = recorderNow();
    if (!mic) { ui.notify(t('Voice input is not available in this browser'), 'error'); return; }
    if (!mic.enabled) { ui.notify(t('Voice input is turned off'), 'warning', { action: { label: 'Set up', run: setUp } }); return; }
    held.recording = true;
    const started = mic.start(() => { if (voiceRef.current && voiceRef.current.key === row.key) show({ ...voiceRef.current, since: Date.now() }); });
    if (!started) { held.recording = false; return; }
    if (!mic.failure) show({ key: row.key, name: nameOf(row), task: row.taskTitle, rect: held.rect, since: 0, cancel: false, sending: false });
  };
  // Ends the press: `send` when the finger was let go near the tile, else the recording is thrown away.
  const endPress = send => {
    const held = press.current;
    press.current = null;
    if (!held) return;
    clearTimeout(held.timer);
    const mic = recorder.current;
    if (!held.recording) { if (mic) mic.unprime(); settle(); return; }
    if (!send || (voiceRef.current && voiceRef.current.cancel)) { mic.cancel(); show(null); settle(); return; }
    if (voiceRef.current) show({ ...voiceRef.current, sending: true });
    void mic.finish().then(({ text, failure }) => {
      show(null);
      if (failure) return; // said by onFail
      if (!text) { ui.notify(t('Nothing heard'), 'info'); return; }
      const target = voiceTarget(held.row, ui.get().sources);
      if (!target) { ui.notify(tfill('Not sent to {1}', keep(nameOf(held.row))), 'error'); return; }
      const say = { t, tfill, keep, errorText };
      const name = nameOf(held.row);
      void spokenForSending({ api, ui, say, name, text, title: held.row.taskTitle, confirm: confirmAsk }).then(words => {
        if (words !== null) void sendSpoken({ api, ui, say, target, name, text: words });
      });
    });
  };
  const away = (held, event) => {
    const dx = Math.max(held.rect.left - event.clientX, 0, event.clientX - held.rect.right);
    const dy = Math.max(held.rect.top - event.clientY, 0, event.clientY - held.rect.bottom);
    return Math.hypot(dx, dy) > sizes.away;
  };

  // The pull up, on the whole row (the tiles' events bubble to it, after their own handlers): once the direction is claimed the sheet appears in the row's
  // place and follows the finger; the let-go opens it or lets it go back into the row (h5.js `pullSwitcher`, `settleSwitcher`).
  const pulling = pull => { const open = ui.get().switcher; return Boolean(open && open.pull === pull); };
  const dropPull = () => {
    const from = swipe.current;
    swipe.current = null;
    if (from && from.pull && pulling(from.pull)) ui.actions.closeSwitcher();
  };
  const track = (event, lifted) => {
    const from = swipe.current;
    if (!from || from.id !== event.pointerId) return;
    const up = from.y - event.clientY;
    if (!lifted) from.samples.push({ t: event.timeStamp, offset: up }); // the speed is that of the moves, up to the lift
    if (from.samples.length > 12) from.samples.shift();
    if (!from.pull) {
      const what = claimPull({ dx: event.clientX - from.x, up, lifted, sizes });
      if (!what) return;
      if (what === 'drop') { swipe.current = null; return; }
      suppress.current = true; // the lift is no tap
      endPress(false);
      settling.current();
      const pull = createPull();
      if (!ui.actions.pullSwitcher(pull)) { swipe.current = null; return; }
      from.pull = pull;
      from.origin = up; // the sheet starts exactly in the row's place
    }
    const { pull } = from;
    if (!pulling(pull)) { swipe.current = null; return; } // closed another way meanwhile
    pull.move(up - from.origin);
    if (!lifted) return;
    swipe.current = null;
    const what = releasePull({ distance: up, travel: pull.travel(), velocity: velocityOf(from.samples, event.timeStamp), sizes });
    if (what !== 'open') ui.actions.closeSwitcher();
    else if (pull.attached) pull.open();
    else ui.actions.settleSwitcher(pull); // the chunk is not there yet: it rises from the row when it comes
  };
  const swipes = {
    onPointerDown: event => {
      if (!event.isPrimary || event.button || voiceRef.current) return;
      swipe.current = { id: event.pointerId, x: event.clientX, y: event.clientY, samples: [{ t: event.timeStamp, offset: 0 }] };
    },
    onPointerMove: event => track(event, false),
    onPointerUp: event => track(event, true),
    onPointerCancel: dropPull,
  };
  useEffect(() => dropPull, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Shows the session of a tile and gives it the keyboard. The field is focused inside the tap itself: iOS opens a keyboard only then.
  const open = row => {
    release(); // the person's own switch is seen at once
    settling.current();
    const chat = row.ui === 'chat';
    const wantsField = chat || !blockEnabled() || blockOpen(foldOf({ terminalAgent: row.agent, input: ui.get().input }));
    if (wantsField) focusField();
    if (!row.current) flushSync(() => ui.actions.openRow(row.ref, { kind: 'terminal', id: row.terminalId }));
    if (wantsField) focusField();
    settling.current = settleKeyboard(ui, row, chat);
  };
  useEffect(() => () => { settling.current(); if (recorder.current) recorder.current.dispose(); }, []);
  // A hidden page ends a recording without sending it.
  useEffect(() => {
    const hidden = () => {
      if (!document.hidden) return;
      endPress(false);
      dropPull();
      clearTimeout(busy.current.flingTimer);
      Object.assign(busy.current, { finger: false, scrolled: false, fling: false });
      settle(0);
    };
    document.addEventListener('visibilitychange', hidden);
    return () => document.removeEventListener('visibilitychange', hidden);
  });

  const handlers = row => ({
    onPointerDown: event => {
      if (event.button || press.current) return;
      down.current = row.key;
      if (voiceRef.current) return;
      suppress.current = false;
      const node = event.currentTarget;
      try { node.setPointerCapture(event.pointerId); } catch { /* the pointer is gone */ }
      if (row.agent === 'claude') { const mic = recorderNow(); if (mic && mic.enabled) mic.prime(); }
      press.current = { row, pointerId: event.pointerId, x: event.clientX, y: event.clientY, rect: node.getBoundingClientRect(), recording: false, held: false, timer: setTimeout(() => { if (press.current) press.current.held = true; startVoice(); }, sizes.holdMs) };
      settle();
    },
    onPointerMove: event => {
      const held = press.current;
      if (!held || held.pointerId !== event.pointerId) return;
      if (held.recording) {
        const gone = away(held, event);
        if (voiceRef.current && voiceRef.current.cancel !== gone) show({ ...voiceRef.current, cancel: gone });
        return;
      }
      // Moved before the hold: the row's scroll (or nothing), never a recording.
      if (!held.held && Math.hypot(event.clientX - held.x, event.clientY - held.y) > sizes.slop) { suppress.current = true; endPress(false); }
    },
    onPointerUp: event => { if (press.current && press.current.pointerId === event.pointerId) endPress(!away(press.current, event)); },
    onPointerCancel: event => { if (press.current && press.current.pointerId === event.pointerId) { suppress.current = true; endPress(false); } },
    onLostPointerCapture: event => { if (press.current && press.current.pointerId === event.pointerId) endPress(false); },
    // The tile takes no focus from the input that has the keyboard up.
    onMouseDown: event => event.preventDefault(),
    onContextMenu: event => event.preventDefault(),
  });
  // One click handler for the row: a tap goes to the tile the finger came down on, also when the tiles slide on under it (and the click lands elsewhere).
  const click = event => {
    const pointer = event.detail !== 0;
    const key = pointer ? down.current : event.target.closest?.('.h5-recent-tile')?.dataset.key;
    down.current = '';
    if (suppress.current && pointer) { suppress.current = false; return; }
    const row = key && known.current.get(key);
    if (row) open(byKey.get(key) || row);
  };

  return (
    <Box
      id="h5-recent-row" role="group" aria-label={t('Recent sessions')}
      onTouchStart={touched} onTouchEnd={touched} onTouchCancel={touched} {...swipes}
      sx={{
        flex: '0 0 auto', position: 'relative', boxSizing: 'border-box', width: '100%', touchAction: 'pan-x', borderTop: 1, borderColor: 'divider', bgcolor: 'background.default',
        pb: state.softKeyboard ? 0 : safeFoot(theme.recentRow.below), userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none',
        // The terminal's own keyboard over the page, or in the bar above: the row stands directly above it ("Recent row").
        'html[data-osk] &': { pb: 0, zIndex: theme.zIndex.appBar + 1, transform: 'translateY(calc(-1 * var(--h5-osk-h, 0px)))' },
        'html[data-listen-bar] &': { pb: 0 },
      }}
    >
      <Box
        ref={strip} className="h5-recent-strip" onClick={click}
        onScroll={() => {
          motion.scrolled();
          const held = press.current;
          if (held && !held.recording) { suppress.current = true; endPress(false); }
          if (busy.current.finger && !(swipe.current && swipe.current.pull)) swipe.current = null; // the finger is scrolling the row
          if (busy.current.finger) busy.current.scrolled = true;
          else if (busy.current.fling) flingOn();
        }}
        sx={{
          position: 'relative', display: 'flex', height: sizes.height, px: `${sizes.pad - sizes.gap / 2}px`, overflowX: 'auto', overflowY: 'hidden',
          overscrollBehaviorX: 'contain', overflowAnchor: 'none', touchAction: 'pan-x', scrollbarWidth: 'none', '&::-webkit-scrollbar': { display: 'none' },
        }}
      >
        {listed.map(row => <Tile key={row.key} row={row} label={labels.get(row.key)} held={voice && voice.key === row.key} handlers={handlers(row)} />)}
      </Box>
      <Listening voice={voice} />
    </Box>
  );
}
