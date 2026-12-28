// The Recent row: the last row of the session page in touch input mode, one small round tile for every recent session ("Recent row" in
// docs/design/session-switcher.md). A tap shows the session and brings up the keyboard its input normally takes; a hold records speech and sends the words
// to that session without switching to it. The rules of the tiles' text and order are recent-row.mjs, the delivery recent-voice.mjs.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Paper from '@mui/material/Paper';
import Portal from '@mui/material/Portal';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import { Reveal, api, errorText, keep, t, tfill } from './common.jsx';
import { createRecorder } from './assignee-voice.mjs';
import { blockEnabled, blockOpen, foldOf } from './input-block-state.mjs';
import { recentRows } from './recent-rows.mjs';
import { safeFoot } from './theme.mjs';
import { recentKey } from './recent-sessions.mjs';
import { stableOrder, tileLabels, voiceTarget } from './recent-row.mjs';
import { sendSpoken } from './recent-voice.mjs';
import { columnStatus } from './session-state.mjs';
import { openIn, quietWord, sessionLook } from './session-look.mjs';
import { TileState } from './SessionIndicator.jsx';
import { STATE_WORDS } from './TaskDrawer.jsx';
import { kindName } from './session-kind.mjs';
import { useStoreKeys } from './use-store.mjs';

const KEYS = ['recent', 'shownTarget', 'taskList', 'terminalActivity', 'terminalLive', 'attention', 'input', 'sources', 'softKeyboard'];
const NO_TASKS = [];
const OPENED = typeof performance !== 'undefined' ? performance.timeOrigin : 0;
// The order of this page's tiles, kept while the page is open (no storage): also over the row being gone for a moment.
const memory = { keys: [], frozen: false };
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
      disableRipple // a ripple fills the 40 x 44px tap area, a square behind the round tile
      sx={theme => ({
        position: 'relative', flex: '0 0 auto', width: theme.recentRow.tile + theme.recentRow.gap, height: theme.recentRow.height,
        '&.Mui-focusVisible .h5-recent-circle': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: 2 },
        '&::after': row.current ? { content: '""', position: 'absolute', bottom: 0, left: theme.recentRow.gap / 2, right: theme.recentRow.gap / 2, height: theme.recentRow.bar, bgcolor: theme.palette.primary.main } : undefined,
      })}
    >
      <Box component="span" className="h5-recent-circle" translate="no"
        sx={theme => ({
          position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', width: theme.recentRow.tile, height: theme.recentRow.tile, borderRadius: '50%',
          bgcolor: row.current ? 'action.selected' : 'action.hover', color: row.current ? 'text.primary' : 'text.secondary',
          fontSize: theme.recentRow.font, fontWeight: theme.recentRow.weight, lineHeight: 1, whiteSpace: 'nowrap',
          '& .h5-ind': { borderRadius: '50%' },
          '.h5-recent-tile:active &': { bgcolor: 'action.selected' },
          ...(held ? { boxShadow: `0 0 0 3px ${theme.palette.primary.main}` } : null),
        })}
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
  const show = next => { voiceRef.current = next; setVoice(next); };
  const press = useRef(null);
  const suppress = useRef(false); // the click after a hold or a scroll is not a tap
  const recorder = useRef(undefined);
  const settling = useRef(() => {});
  const strip = useRef(null);
  // The height of the row, for the keyboard that lies in the bar above it (Terminal.jsx `OSK_INLINE`).
  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--h5-recent-h', `${sizes.height + 1}px`);
    return () => { document.documentElement.style.removeProperty('--h5-recent-h'); };
  }, [sizes.height]);

  // The tiles' places: the list's order when the page opens, then each stays ("Order" in "Recent row").
  const order = useMemo(() => {
    // The list itself is in the order of use (`rows` puts the shown session first).
    const entries = (state.recent || []).map(entry => ({ key: recentKey(entry), lastUsed: entry.lastUsed }));
    const keys = stableOrder(memory.keys, entries, { openedAt: OPENED, frozen: memory.frozen });
    memory.keys = keys;
    const store = window.TAPageState;
    // An older server, or one with no shared state, never answers: this device's list is the list.
    if (!store || !store.answered || store.answered() || (store.supported && store.supported() === false)) memory.frozen = true;
    return keys;
  }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps
  const byKey = new Map(rows.map(row => [row.key, row]));
  const listed = order.map(key => byKey.get(key)).filter(Boolean);
  const labels = tileLabels(listed.map(row => ({ key: row.key, name: row.named ? row.name : t(row.name) || kindName(row), taskTitle: row.taskTitle })));
  const currentKey = (rows.find(row => row.current) || {}).key || '';

  // The current tile is in view; nothing moves by itself but this.
  const reveal = () => {
    const box = strip.current;
    const node = box && box.querySelector('[data-current]');
    if (!node) return;
    const left = node.offsetLeft;
    const most = Math.max(0, left - sizes.pad + sizes.gap / 2);
    const least = left + node.offsetWidth + sizes.pad - sizes.gap / 2 - box.clientWidth;
    if (box.scrollLeft > most) box.scrollLeft = most;
    if (box.scrollLeft < least) box.scrollLeft = least;
  };
  useLayoutEffect(reveal, [currentKey, listed.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const box = strip.current;
    if (!box || typeof ResizeObserver !== 'function') return undefined;
    const observer = new ResizeObserver(reveal);
    observer.observe(box);
    return () => observer.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // While a hold records, the finger that slides away must not scroll the row.
  useEffect(() => {
    const box = strip.current;
    if (!box) return undefined;
    const keepStill = event => { if (press.current && press.current.recording && event.cancelable) event.preventDefault(); };
    box.addEventListener('touchmove', keepStill, { passive: false });
    return () => box.removeEventListener('touchmove', keepStill);
  }, []);

  const setUp = () => ui.actions.openSettings('translation');
  const recorderNow = () => {
    if (recorder.current === undefined) {
      recorder.current = createRecorder({ id: 'h5-recent-voice' });
      if (recorder.current) {
        recorder.current.onFail(detail => {
          show(null);
          press.current = null;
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
    if (!held.recording) { if (mic) mic.unprime(); return; }
    if (!send || (voiceRef.current && voiceRef.current.cancel)) { mic.cancel(); show(null); return; }
    if (voiceRef.current) show({ ...voiceRef.current, sending: true });
    void mic.finish().then(({ text, failure }) => {
      show(null);
      if (failure) return; // said by onFail
      if (!text) { ui.notify(t('Nothing heard'), 'info'); return; }
      const target = voiceTarget(held.row, ui.get().sources);
      if (!target) { ui.notify(tfill('Not sent to {1}', keep(nameOf(held.row))), 'error'); return; }
      void sendSpoken({ api, ui, say: { t, tfill, keep, errorText }, target, name: nameOf(held.row), text });
    });
  };
  const away = (held, event) => {
    const dx = Math.max(held.rect.left - event.clientX, 0, event.clientX - held.rect.right);
    const dy = Math.max(held.rect.top - event.clientY, 0, event.clientY - held.rect.bottom);
    return Math.hypot(dx, dy) > sizes.away;
  };

  // Shows the session of a tile and gives it the keyboard. The field is focused inside the tap itself: iOS opens a keyboard only then.
  const open = row => {
    memory.frozen = true; // a tile that was tapped stays where it was, also when the shared list is not there yet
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
    const hidden = () => { if (document.hidden) endPress(false); };
    document.addEventListener('visibilitychange', hidden);
    return () => document.removeEventListener('visibilitychange', hidden);
  });

  const handlers = row => ({
    onPointerDown: event => {
      if (event.button || press.current || voiceRef.current) return;
      suppress.current = false;
      const node = event.currentTarget;
      try { node.setPointerCapture(event.pointerId); } catch { /* the pointer is gone */ }
      if (row.agent === 'claude') { const mic = recorderNow(); if (mic && mic.enabled) mic.prime(); }
      press.current = { row, pointerId: event.pointerId, x: event.clientX, y: event.clientY, rect: node.getBoundingClientRect(), recording: false, held: false, timer: setTimeout(() => { if (press.current) press.current.held = true; startVoice(); }, sizes.holdMs) };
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
    onClick: event => {
      if (suppress.current && event.detail !== 0) { suppress.current = false; return; }
      open(row);
    },
  });

  return (
    <Box
      id="h5-recent-row" role="group" aria-label={t('Recent sessions')}
      sx={{
        flex: '0 0 auto', position: 'relative', boxSizing: 'border-box', width: '100%', borderTop: 1, borderColor: 'divider', bgcolor: 'background.default',
        pb: state.softKeyboard ? 0 : safeFoot(theme.recentRow.below), userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none',
        // The terminal's own keyboard over the page, or in the bar above: the row stands directly above it ("Recent row").
        'html[data-osk] &': { pb: 0, zIndex: theme.zIndex.appBar + 1, transform: 'translateY(calc(-1 * var(--h5-osk-h, 0px)))' },
        'html[data-listen-bar] &': { pb: 0 },
      }}
    >
      <Box
        ref={strip} className="h5-recent-strip" onScroll={() => { const held = press.current; if (held && !held.recording) { suppress.current = true; endPress(false); } }}
        sx={{
          position: 'relative', display: 'flex', height: sizes.height, px: `${sizes.pad - sizes.gap / 2}px`, overflowX: 'auto', overflowY: 'hidden',
          overscrollBehaviorX: 'contain', touchAction: 'pan-x', scrollbarWidth: 'none', '&::-webkit-scrollbar': { display: 'none' },
        }}
      >
        {listed.map(row => <Tile key={row.key} row={row} label={labels.get(row.key)} held={voice && voice.key === row.key} handlers={handlers(row)} />)}
      </Box>
      <Listening voice={voice} />
    </Box>
  );
}
