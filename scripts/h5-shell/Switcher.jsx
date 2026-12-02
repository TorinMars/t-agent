// The Recent sessions sheet ("Session switcher" in docs/design/session-switcher.md): the switch button (`#h5-cycle`, Terminal.jsx) opens the recently
// shown sessions as a list in a sheet that rises from the bottom of the terminal area: 8px top corners, a drag handle, the title with "Clear list", the
// first row "Next session that needs you" when a session waits, then one row per session, most recent first (the rows of the Recent tab, RecentRow.jsx).
// The current session is first and has no remove button; the previous session (the one a second press of the switch button opens) is selected when the
// sheet opens and holds the keyboard selection. A tap on a row, Enter or another press of the switch button opens that session and closes the sheet; a tap
// on the scrim, a swipe down, the back button (back.mjs: a layer) or Escape close it without switching. The x of a row removes it from the list only
// (h5.js `removeRecent`, with Undo in a snackbar). On a computer: Up / Down move the selection (it wraps), Home / End jump, Delete or Backspace removes the
// selected row, and a line at the bottom names the keys.
// It is not a MUI modal (no focus trap over the whole page, no full-screen backdrop): the sheet and its scrim cover the terminal area only, so the tool
// row with the pressed switch button stays visible and reachable (a touch screen: everything above `#h5-actions`; a computer: above `#h5-bottom`).
// The single view's only: a pane never opens it (h5.js). The list is h5.js's (`state.recent`, recent-sessions.mjs).
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Fade from '@mui/material/Fade';
import Paper from '@mui/material/Paper';
import Slide from '@mui/material/Slide';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { t } from './common.jsx';
import { columnStatus } from './columns.mjs';
import { NextWaiting, RecentRow, useMinute, whenText } from './RecentRow.jsx';
import { recentRows } from './recent-rows.mjs';
import { moveSelection, recentKey, removableAt, selectionAfterRemove, startIndex } from './recent-sessions.mjs';
import { TOUCH } from './theme.mjs';
import { nextWaitingRow } from './waiting.mjs';
import { useStoreKeys } from './use-store.mjs';

const OPEN_KEYS = ['recent', 'shownTarget', 'taskList', 'terminalActivity', 'attention', 'input', 'waitSince', 'waitNames'];
const SHEET_WIDE = 560; // the sheet on a computer
const SHEET_SHARE = 0.6; // at most this part of the screen's height, then the list scrolls
const CLOSE_PULL = 80; // a swipe down this far closes it (or a quick flick, FLICK_V px/ms over at least 30px)
const FLICK_V = 0.6;
const NO_TASKS = [];

// The row `li` in view inside the list `list`, moved as little as possible: only the list scrolls. Both boxes are read the same way, so the sheet's own
// motion (it is still on its way up when it opens) does not count.
export function showRow(list, li) {
  if (!list || !li) return;
  const box = list.getBoundingClientRect();
  const row = li.getBoundingClientRect();
  if (row.top < box.top) list.scrollTop -= box.top - row.top;
  else if (row.bottom > box.bottom) list.scrollTop += row.bottom - box.bottom;
}

// Drawn by App.jsx from the lazy chunk (lazy-screens.jsx) with the `switcher` key only: closed, it draws nothing and reads nothing else.
export function Switcher({ state, ui }) {
  if (!state.switcher) return null;
  return <OpenSwitcher key={state.switcher.seq} ui={ui} switcher={state.switcher} />;
}

// The place of the sheet's scrim: the terminal area (computer) or everything above the tool row (touch), measured from the page itself, kept current.
function useArea(touch) {
  const [area, setArea] = useState(null);
  useLayoutEffect(() => {
    const measure = () => {
      const app = document.getElementById('h5-app');
      if (!app) return;
      const box = app.getBoundingClientRect();
      const terminal = document.getElementById('h5-terminal');
      const top = touch || !terminal ? box.top : terminal.getBoundingClientRect().top;
      const edge = document.getElementById(touch ? 'h5-actions' : 'h5-bottom');
      const bottom = edge ? edge.getBoundingClientRect().top : box.bottom;
      const next = { left: Math.round(box.left), top: Math.round(top), width: Math.round(box.width), height: Math.max(0, Math.round(bottom - top)) };
      setArea(before => (before && before.left === next.left && before.top === next.top && before.width === next.width && before.height === next.height ? before : next));
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    for (const id of ['h5-app', 'h5-bottom', 'h5-header']) { const el = document.getElementById(id); if (el && observer) observer.observe(el); }
    window.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); window.visualViewport?.removeEventListener('resize', measure); };
  }, [touch]);
  return area;
}

function OpenSwitcher({ ui, switcher }) {
  const state = useStoreKeys(ui, OPEN_KEYS);
  const touch = state.input !== 'pointer';
  const area = useArea(touch);
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const now = useMinute();
  const rootRef = useRef(null);
  const listRef = useRef(null);
  const gesture = useRef(null);
  const [pull, setPull] = useState(0); // a swipe down in progress (touch), in px
  const [scrollable, setScrollable] = useState(false);
  // The rows are fixed while it is open (the shown session does not change meanwhile: that closes it, h5.js); one removed from the list goes, and
  // Undo brings it back in its place.
  const opened = useMemo(() => (Array.isArray(state.recent) ? state.recent.slice() : []), []); // eslint-disable-line react-hooks/exhaustive-deps
  const entries = useMemo(() => {
    const listed = new Set((state.recent || []).map(recentKey));
    return opened.filter(entry => listed.has(recentKey(entry)));
  }, [opened, state.recent]);
  const tasks = (state.taskList && state.taskList.tasks) || NO_TASKS;
  const items = state.attention && state.attention.items;
  const rows = useMemo(() => recentRows(entries, {
    shown: state.shownTarget, tasks,
    statusOf: entry => columnStatus({ target: entry }, { activity: state.terminalActivity, items }).state,
    kindOf: entry => columnStatus({ target: entry }, { activity: state.terminalActivity, items }).kind,
  }), [entries, state.shownTarget, tasks, state.terminalActivity, items]);
  const count = rows.length;
  const [sel, setSel] = useState(() => startIndex(recentRows(opened, { shown: state.shownTarget })));
  const selRef = useRef(sel);
  selRef.current = sel;
  const selected = Math.min(sel, Math.max(0, count - 1));
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const leaving = useRef(false);
  // "Next session that needs you · <name>": the session that has waited longest (waiting.mjs); it opens that session.
  const next = nextWaitingRow({ terminalActivity: state.terminalActivity, shownTarget: state.shownTarget, waitSince: state.waitSince, recent: state.recent, waitNames: state.waitNames });
  useEffect(() => { if (next && !next.name && ui.actions.nameWaiting) void ui.actions.nameWaiting(next); }, [next && next.key, next && next.name]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => ui.actions.closeSwitcher();
  const choose = index => {
    const row = rows[index];
    if (!row || leaving.current) { if (!row) close(); return; }
    leaving.current = true;
    document.getElementById('h5-cycle')?.focus({ preventScroll: true }); // the focus leaves the sheet before it goes (the terminal may take it next)
    if (!row.current) ui.actions.openRow(row.ref, { kind: 'terminal', id: row.terminalId });
    close();
  };
  // Remove from Recent: only the list changes (Undo in a snackbar). The selection stays on the row that took its place.
  const remove = index => {
    if (!removableAt(rows, index) || leaving.current) return;
    if (!ui.actions.removeRecent([rows[index].key])) return;
    setSel(selRef.current > index ? selRef.current - 1 : selRef.current === index ? selectionAfterRemove(index, count - 1) : selRef.current);
    rootRef.current?.focus({ preventScroll: true }); // the focus effect moves it on to the selected row
  };
  // Another press of the switch button while open: the selected row (the previous session, unless the keys moved it).
  const pressSeen = useRef(switcher.press);
  useEffect(() => {
    if (switcher.press === pressSeen.current) return;
    pressSeen.current = switcher.press;
    choose(selectedRef.current);
  });
  // The focus: onto the selected row when it opens and as the selection moves; back to the switch button when it closes (unless something else, the
  // terminal after a switch, has taken it already). The selected row scrolls into view inside the list only (`showRow`): `scrollIntoView` scrolls every
  // box around the row, and while the sheet rises it is still below its place, so the box that holds the sheet was scrolled to reach the row; the sheet
  // then rose past its place and jumped back when the motion ended ("The sheet rises without a jump" in docs/design/session-switcher.md).
  useEffect(() => {
    const root = rootRef.current;
    if (!root || leaving.current) return;
    const button = root.querySelector('[data-selected="true"] .h5-recent-main');
    const active = document.activeElement;
    if (!active || active === document.body || root.contains(active)) (button || root).focus({ preventScroll: true });
    showRow(listRef.current, button && button.closest('li'));
  }, [selected, count, area]);
  useLayoutEffect(() => () => {
    const active = document.activeElement;
    const root = rootRef.current;
    if (!active || active === document.body || (root && root.contains(active))) document.getElementById('h5-cycle')?.focus({ preventScroll: true });
  }, []);
  // A list taller than the sheet scrolls; one that fits lets a swipe down anywhere on the sheet close it (touch-action).
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list) setScrollable(list.scrollHeight > list.clientHeight + 1);
  });

  if (!area) return null;
  const full = touch && area.width < 600; // a phone: the full width; else 560px, or the whole area when that is narrower
  const maxHeight = Math.max(160, Math.min(area.height, Math.round(window.innerHeight * SHEET_SHARE)));

  const onKeyDown = event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key === 'Tab') { event.preventDefault(); return; } // one stop: the selected row (a modal keeps the focus)
    if (leaving.current || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); setSel(moveSelection(selected, 1, count)); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setSel(moveSelection(selected, -1, count)); }
    else if (event.key === 'Home') { event.preventDefault(); setSel(0); }
    else if (event.key === 'End') { event.preventDefault(); setSel(Math.max(0, count - 1)); }
    else if (event.key === 'Enter' && !event.target.closest('.h5-recent-main')) { event.preventDefault(); choose(selected); } // a row's own Enter is its click
    else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); remove(selected); }
  };
  // A swipe down closes (touch): from the handle and title, or from anywhere on the sheet when the list does not scroll.
  const onPointerDown = event => {
    if (event.pointerType === 'mouse') return;
    gesture.current = { id: event.pointerId, y: event.clientY, lastY: event.clientY, lastT: event.timeStamp, v: 0, moved: false };
  };
  const onPointerMove = event => {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId) return;
    const dy = event.clientY - g.y;
    if (!g.moved && dy < 8) return;
    g.moved = true;
    const dt = Math.max(1, event.timeStamp - g.lastT);
    g.v = (event.clientY - g.lastY) / dt;
    g.lastY = event.clientY;
    g.lastT = event.timeStamp;
    setPull(Math.max(0, dy));
  };
  const onPointerUp = event => {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId) return;
    gesture.current = null;
    const dy = event.clientY - g.y;
    setPull(0);
    if (event.type === 'pointerup' && g.moved && (dy > CLOSE_PULL || (dy > 30 && g.v > FLICK_V))) close();
  };

  const width = full ? area.width : Math.min(SHEET_WIDE, area.width);
  const left = area.left + Math.round((area.width - width) / 2);
  const sheet = (
    <Paper
      className="h5-switcher-sheet" elevation={8} square
      sx={{
        width: '100%', maxHeight, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderTopLeftRadius: 8, borderTopRightRadius: 8,
        '& .h5-switcher-head': { touchAction: 'none' },
        '& .h5-switcher-list': { touchAction: scrollable ? 'pan-y' : 'none' },
      }}
    >
      <Box className="h5-switcher-head" sx={{ flex: '0 0 auto' }}>
        <Box className="h5-switcher-handle" aria-hidden="true" sx={{ width: 32, height: 4, borderRadius: 2, bgcolor: 'action.disabled', mx: 'auto', mt: 1 }} />
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, pl: 2, pr: 1, minHeight: 48 }}>
          <Typography variant="h6" component="h2" sx={{ flex: '1 1 auto', minWidth: 0 }}>{t('Recent sessions')}</Typography>
          {rows.some(row => !row.current) ? (
            <Button id="h5-switcher-clear" size="small" onClick={() => ui.actions.clearRecent()} sx={{ flex: '0 0 auto', [TOUCH]: { minHeight: 44, px: 1.5 } }}>{t('Clear list')}</Button>
          ) : null}
        </Box>
      </Box>
      {next ? (
        <Box sx={{ flex: '0 0 auto', px: 1, pb: 0.5 }}>
          <NextWaiting next={next} id="h5-switcher-next" className="h5-switcher-next" onOpen={() => { close(); ui.actions.openRow(next.ref, { kind: 'terminal', id: next.terminalId }); }} />
        </Box>
      ) : null}
      <Box ref={listRef} component="ul" className="h5-switcher-list" aria-label={t('Recent sessions')} sx={{ listStyle: 'none', m: 0, p: 0, px: 1, pb: 1, flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain' }}>
        {rows.map((row, index) => (
          <RecentRow
            key={row.key} row={row} when={whenText(row, now)} ui={ui} selected={index === selected}
            sheet={{ onOpen: () => choose(index), onRemove: () => remove(index) }}
          />
        ))}
        {count ? null : (
          <Typography component="li" variant="body2" color="text.secondary" sx={{ py: 3, textAlign: 'center' }}>{t('No recent sessions yet')}</Typography>
        )}
      </Box>
      {touch ? null : (
        <Box className="h5-switcher-keys" sx={{ flex: '0 0 auto', px: 2, py: 1, borderTop: 1, borderColor: 'divider', typography: 'caption', color: 'text.secondary' }}>
          {t('↑ ↓ to move · Enter to open · Delete removes from the list · Esc to close')}
        </Box>
      )}
    </Paper>
  );
  const motion = reduced ? 0 : { enter: 225, exit: 195 };
  const content = (
    <Box
      ref={rootRef} id="h5-switcher" className="h5-switcher" role="dialog" aria-modal="true" aria-label={t('Recent sessions')} tabIndex={-1}
      data-layout={touch ? 'touch' : 'pointer'} onKeyDown={onKeyDown}
      // `clip`, not only `hidden`: a hidden box can still be scrolled (a focus, a scroll into view), and the sheet below its place while it rises gives it
      // something to scroll to; a clipped box has no scroll position at all.
      sx={{ position: 'fixed', left: area.left, top: area.top, width: area.width, height: area.height, zIndex: 1100, overflow: 'hidden', '@supports (overflow: clip)': { overflow: 'clip' }, outline: 'none', color: 'text.primary' }}
    >
      {/* The scrim: the drawer's 32% black over the terminal area; a tap on it closes the sheet. */}
      <Fade in appear timeout={motion}>
        <Box className="h5-switcher-scrim" onClick={close} sx={{ position: 'absolute', inset: 0, bgcolor: 'rgba(0, 0, 0, 0.32)' }} />
      </Fade>
      {/* The sheet rises from the bottom (MUI's standard sheet motion); with reduced motion it fades in. */}
      <Box
        className="h5-switcher-pull" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        sx={{ position: 'absolute', left: left - area.left, bottom: 0, width, transform: pull ? `translateY(${pull}px)` : undefined }}
      >
        {reduced ? <Fade in appear timeout={0}>{sheet}</Fade> : <Slide in appear direction="up" timeout={motion}>{sheet}</Slide>}
      </Box>
    </Box>
  );
  return createPortal(content, document.body);
}
