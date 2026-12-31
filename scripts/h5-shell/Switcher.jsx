// The Recent sessions sheet ("Session switcher" in docs/design/session-switcher.md): the switch button (`#h5-cycle`, Terminal.jsx), or a swipe up on the
// Recent row (RecentStrip.jsx), opens the recently shown sessions as a list in a sheet that rises from the bottom of the terminal area: 8px top corners, a drag handle, the title with "Clear list", the
// first row "Next session that needs you" when a session waits, then one row per session, most recent first (the rows of the Recent tab, RecentRow.jsx).
// The current session is first and has no remove button. The row selected when the sheet opens holds the keyboard selection: with a pointer the previous
// session (the one a second press of the switch button opens); in touch input mode the current session's row, and another press still opens the previous
// one while the selection was not moved (the owner's decision, 2026-12-25). A tap on a row, Enter or another press opens a session and closes the sheet; a tap
// on the scrim, a swipe down, the back button (back.mjs: a layer) or Escape close it without switching. The x of a row removes it from the list only
// (h5.js `removeRecent`, with Undo in a snackbar). On a computer: Up / Down move the selection (it wraps), Home / End jump, Delete or Backspace removes the
// selected row, and a line at the bottom names the keys.
// It is not a MUI modal (no focus trap over the whole page, no full-screen backdrop): the sheet and its scrim cover the terminal area only, so the tool
// row with the pressed switch button stays visible and reachable (a touch screen: everything above `#h5-actions`; a computer: above `#h5-bottom`).
// The list is h5.js's (`state.recent`, recent-sessions.mjs). In touch input mode with a Recent row the sheet is pulled out of that row and collapses back
// into it (RowPull.jsx, "The sheet and the Recent row" in docs/design/session-switcher.md).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Fade from '@mui/material/Fade';
import Paper from '@mui/material/Paper';
import Slide from '@mui/material/Slide';
import Typography from '@mui/material/Typography';
import { t } from './common.jsx';
import { columnStatus } from './session-state.mjs';
import { openIn } from './session-look.mjs';
import { NextWaiting, RecentRow, useMinute, whenTexts } from './RecentRow.jsx';
import { recentRows } from './recent-rows.mjs';
import { moveSelection, openingIndex, pressTarget, recentKey, removableAt, selectionAfterRemove } from './recent-sessions.mjs';
import { SoftFade, TOUCH } from './theme.mjs';
import { rowOverTerminal } from './input-block.mjs';
import { nextWaitingRow } from './waiting.mjs';
import { useStoreKeys } from './use-store.mjs';
import { useReducedMotion } from './motion.mjs';
import { useSheetDrag } from './BottomSheet.jsx';
import { recentRowNode, useRowPull } from './RowPull.jsx';

const OPEN_KEYS = ['recent', 'shownTarget', 'taskList', 'sources', 'terminalActivity', 'terminalLive', 'attention', 'input', 'waitSince', 'waitNames'];
const SHEET_WIDE = 560; // the sheet on a computer
const SHEET_SHARE = 0.6; // at most this part of the screen's height, then the list scrolls
const NO_TASKS = [];
// Where the focus goes when the sheet closes: the Recent button of the tools row (a pointer), else the header's title (touch input mode has no button;
// a swipe up on the Recent row and Cmd/Ctrl+J of a hardware keyboard open the sheet there, "Session switcher" in docs/design/session-switcher.md). The input row over the prompt keeps the
// button in the tree without showing it: then the header's title, or a computer's field.
const seen = node => (node && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden' ? node : null);
const opener = () => seen(document.getElementById('h5-cycle')) || seen(document.getElementById('h5-title-switch')) || seen(document.getElementById('h5-translate-input'));

// The row `li` in view inside the list `list`, moved as little as possible: only the list scrolls. Both boxes are read the same way, so the sheet's own
// motion (it is still on its way up when it opens) does not count.
export function showRow(list, li) {
  if (!list || !li) return;
  const box = list.getBoundingClientRect();
  const row = li.getBoundingClientRect();
  if (row.top < box.top) list.scrollTop -= box.top - row.top;
  else if (row.bottom > box.bottom) list.scrollTop += row.bottom - box.bottom;
}

// Drawn by App.jsx from the lazy chunk (lazy-screens.jsx) with the `switcher` key only: closed, it draws nothing and reads nothing else. A sheet that
// stands on the Recent row is kept, closed, while it collapses into the row (`closing`); every other one goes at once.
export function Switcher({ state, ui }) {
  const [kept, setKept] = useState(null);
  const collapses = useRef(false);
  if (state.switcher && kept !== state.switcher) setKept(state.switcher);
  const gone = useCallback(() => setKept(null), []);
  const switcher = state.switcher || (collapses.current ? kept : null);
  if (!switcher) return null;
  return <OpenSwitcher key={switcher.seq} ui={ui} switcher={switcher} closing={!state.switcher} collapses={collapses} onGone={gone} />;
}

// The place of the sheet's scrim: the terminal area (computer) or the whole page with its bottom rows (touch), measured from the page itself, kept current.
function useArea(touch) {
  const [area, setArea] = useState(null);
  useLayoutEffect(() => {
    const measure = () => {
      const app = document.getElementById('h5-app');
      if (!app) return;
      const box = app.getBoundingClientRect();
      const terminal = document.getElementById('h5-terminal');
      const top = touch || !terminal ? box.top : terminal.getBoundingClientRect().top;
      // Touch: the sheet covers the bottom rows and the Recent row too and stands on the bottom edge. A computer: it ends above the one row, whose Recent
      // button stays reachable.
      const bar = document.getElementById('h5-bottom');
      // The input row over the prompt lies inside the terminal, with the footer under it: the sheet covers it and stands on the terminal's bottom edge.
      const floats = bar && rowOverTerminal(bar.getAttribute('data-block'));
      const bottom = touch || !bar ? box.bottom : floats ? (terminal ? terminal.getBoundingClientRect().bottom : box.bottom) : bar.getBoundingClientRect().top;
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

function OpenSwitcher({ ui, switcher, closing, collapses, onGone }) {
  const state = useStoreKeys(ui, OPEN_KEYS);
  const touch = state.input !== 'pointer';
  const measured = useArea(touch);
  const pull = switcher.pull || null;
  // In touch input mode with a Recent row the row is the sheet's collapsed state: it rises out of it and goes back into it (RowPull.jsx).
  const [fromRow] = useState(() => touch && Boolean(recentRowNode()));
  collapses.current = fromRow;
  const wasOpen = useRef(false); // it has been open (not only pulled at): the focus is its own to give back
  if (!pull && !closing) wasOpen.current = true;
  const reduced = useReducedMotion();
  const now = useMinute();
  const rootRef = useRef(null);
  const listRef = useRef(null);
  const scrimRef = useRef(null);
  const [sheetNode, setSheetNode] = useState(null);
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
  const current = useMemo(() => recentRows(entries, {
    shown: state.shownTarget, tasks, sources: state.sources,
    statusOf: entry => columnStatus({ target: entry }, { activity: state.terminalActivity, items }).state,
    kindOf: entry => columnStatus({ target: entry }, { activity: state.terminalActivity, items }).kind,
    openOf: entry => openIn((state.terminalLive || {})[entry.sourceKey], entry.taskId, entry.terminalId),
  }), [entries, state.shownTarget, tasks, state.terminalActivity, state.terminalLive, items]);
  const rowsKept = useRef(current);
  if (!closing) rowsKept.current = current; // while it collapses the rows stay as they were (the session chosen does not jump to the top)
  const rows = rowsKept.current;
  const count = rows.length;
  const [sel, setSel] = useState(() => openingIndex(recentRows(opened, { shown: state.shownTarget }), { touch }));
  const moved = useRef(false); // the keys moved the selection
  const selRef = useRef(sel);
  selRef.current = sel;
  const selected = Math.min(sel, Math.max(0, count - 1));
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const leaving = useRef(false);
  const byKey = useRef(false); // the last thing done to the sheet was a key that closes it (a finger on the sheet or its scrim clears it)
  // "Next session that needs you · <name>": the session that has waited longest (waiting.mjs); it opens that session.
  const next = nextWaitingRow({ terminalActivity: state.terminalActivity, shownTarget: state.shownTarget, waitSince: state.waitSince, recent: state.recent, waitNames: state.waitNames });
  useEffect(() => { if (next && !next.name && ui.actions.nameWaiting) void ui.actions.nameWaiting(next); }, [next && next.key, next && next.name]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => ui.actions.closeSwitcher();
  // The focus as the sheet goes. Touch input mode closed by a finger (or Back): the focus leaves the sheet and goes nowhere, so no outline is drawn on the
  // title and no phone keyboard opens. With a pointer or a hardware keyboard it goes to the opener.
  const leaveFocus = () => {
    if (!touch || byKey.current) { opener()?.focus({ preventScroll: true }); return; }
    const active = document.activeElement;
    if (active && rootRef.current?.contains(active)) active.blur();
  };
  const choose = index => {
    const row = rows[index];
    if (!row || leaving.current) { if (!row) close(); return; }
    leaving.current = true;
    leaveFocus(); // the focus leaves the sheet before it goes (the terminal may take it next)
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
  // Another press of an opener while open: the selected row, or in touch input mode the previous session while the keys have not moved the selection.
  const pressSeen = useRef(switcher.press);
  useEffect(() => {
    if (switcher.press === pressSeen.current) return;
    pressSeen.current = switcher.press;
    byKey.current = true; // in touch input mode only Cmd/Ctrl+J presses again
    choose(pressTarget(selectedRef.current, { touched: moved.current, touch, rows }));
  });
  // The focus: onto the selected row when it opens and as the selection moves; `leaveFocus` when it closes (unless something else, the
  // terminal after a switch, has taken it already). The selected row scrolls into view inside the list only (`showRow`): `scrollIntoView` scrolls every
  // box around the row, and while the sheet rises it is still below its place, so the box that holds the sheet was scrolled to reach the row; the sheet
  // then rose past its place and jumped back when the motion ended ("The sheet rises without a jump" in docs/design/session-switcher.md).
  useEffect(() => {
    const root = rootRef.current;
    if (!root || leaving.current || pull || closing) return;
    const button = root.querySelector('[data-selected="true"] .h5-recent-main');
    const active = document.activeElement;
    if (!active || active === document.body || root.contains(active)) (button || root).focus({ preventScroll: true });
    showRow(listRef.current, button && button.closest('li'));
  }, [selected, count, measured, pull, closing]);
  const gaveBack = useRef(false);
  const giveFocusBack = () => {
    if (gaveBack.current || !wasOpen.current) return;
    gaveBack.current = true;
    const active = document.activeElement;
    const root = rootRef.current;
    if (!active || active === document.body || (root && root.contains(active))) leaveFocus();
  };
  useLayoutEffect(() => giveFocusBack, []); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { if (closing) giveFocusBack(); }, [closing]); // eslint-disable-line react-hooks/exhaustive-deps
  // A list taller than the sheet scrolls; one that fits lets a swipe down anywhere on the sheet close it (touch-action).
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list) setScrollable(list.scrollHeight > list.clientHeight + 1);
  });

  // A swipe down closes it (touch): from the handle and title, from a list scrolled to its top, or from anywhere on the sheet when the list does not
  // scroll; the sheet follows the finger ("Bottom sheets" in docs/design/page-dialogs.md).
  // While pulled at, the sheet stands where the row stands (over a keyboard too); once open, on the bottom edge as ever.
  const rowNow = fromRow && pull && measured ? recentRowNode() : null;
  const area = rowNow ? { ...measured, height: Math.max(0, Math.round(rowNow.getBoundingClientRect().bottom - measured.top)) } : measured;
  const rowPull = useRowPull({ enabled: fromRow, ready: Boolean(area), pull, closing, ui, onGone });
  useSheetDrag(fromRow ? (pull || closing ? null : rowPull.layer) : sheetNode, { open: !closing, onClose: close, scrim: () => scrimRef.current, surface: fromRow ? rowPull.surface : null });

  if (!area) return null;
  const full = touch && area.width < 600; // a phone: the full width; else 560px, or the whole area when that is narrower
  const maxHeight = Math.max(160, Math.min(area.height, Math.round(window.innerHeight * SHEET_SHARE)));

  const onKeyDown = event => {
    if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') byKey.current = true;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key === 'Tab') { event.preventDefault(); return; } // one stop: the selected row (a modal keeps the focus)
    if (leaving.current || event.altKey || event.ctrlKey || event.metaKey) return;
    const move = index => { event.preventDefault(); moved.current = true; setSel(index); };
    if (event.key === 'ArrowDown') move(moveSelection(selected, 1, count));
    else if (event.key === 'ArrowUp') move(moveSelection(selected, -1, count));
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(Math.max(0, count - 1));
    else if (event.key === 'Enter' && !event.target.closest('.h5-recent-main')) { event.preventDefault(); choose(selected); } // a row's own Enter is its click
    else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); remove(selected); }
  };

  const width = full ? area.width : Math.min(SHEET_WIDE, area.width);
  const left = area.left + Math.round((area.width - width) / 2);
  const sheet = (
    <Paper
      ref={fromRow ? rowPull.setSheet : setSheetNode} className="h5-switcher-sheet" elevation={8} square
      sx={{
        ...(fromRow ? { boxShadow: 'none', position: 'relative' } : null), // the shadow is its own element, faded in (RowPull.jsx)
        width: '100%', maxHeight, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderTopLeftRadius: 8, borderTopRightRadius: 8,
        '& .h5-switcher-head': { touchAction: 'none' },
        '& .h5-switcher-list': { touchAction: scrollable ? 'pan-y' : 'none' },
      }}
    >
      <Box ref={fromRow ? rowPull.setHead : undefined} className="h5-switcher-head" data-sheet-grip="" sx={{ flex: '0 0 auto' }}>
        {/* The grip, as the shared sheet's: in touch input mode only (a computer closes with Escape or a click beside the sheet). */}
        <Box className="h5-switcher-handle" aria-hidden="true" sx={{ display: 'none', width: 32, height: 4, borderRadius: 2, bgcolor: 'action.disabled', mx: 'auto', mt: 1, [TOUCH]: { display: 'block' } }} />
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
            key={row.key} row={row} {...whenTexts(row, now)} ui={ui} selected={index === selected}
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
  const motion = { enter: 225, exit: 195 };
  const Fading = reduced ? SoftFade : Fade; // with reduced motion: the short fade of the theme (theme.mjs)
  const content = (
    <Box
      ref={rootRef} id="h5-switcher" className="h5-switcher" role="dialog" aria-modal="true" aria-label={t('Recent sessions')} tabIndex={-1}
      data-phase={closing ? 'closing' : pull ? 'pull' : 'open'} inert={closing}
      data-layout={touch ? 'touch' : 'pointer'} onKeyDown={onKeyDown} onPointerDownCapture={() => { byKey.current = false; }}
      // `clip`, not only `hidden`: a hidden box can still be scrolled (a focus, a scroll into view), and the sheet below its place while it rises gives it
      // something to scroll to; a clipped box has no scroll position at all.
      sx={{ position: 'fixed', left: area.left, top: area.top, width: area.width, height: area.height, zIndex: 1100, overflow: 'hidden', '@supports (overflow: clip)': { overflow: 'clip' }, outline: 'none', color: 'text.primary', ...(closing ? { pointerEvents: 'none' } : null) }}
    >
      {fromRow ? (
        <>
          {/* The sheet out of the Recent row: its scrim, shadow, the row's copy and its place are written by RowPull.jsx (transform and opacity only). */}
          <Box ref={node => { scrimRef.current = node; rowPull.setScrim(node); }} className="h5-switcher-scrim" onClick={close} sx={{ position: 'absolute', inset: 0, bgcolor: 'rgba(0, 0, 0, 0.32)', opacity: 0 }} />
          <Box ref={rowPull.setLayer} className="h5-switcher-pull" sx={{ position: 'absolute', left: left - area.left, bottom: 0, width, transform: 'translate(0px, 100%)' }}>
            <Box ref={rowPull.setShadow} aria-hidden="true" sx={{ position: 'absolute', inset: 0, borderTopLeftRadius: 8, borderTopRightRadius: 8, boxShadow: 8, opacity: 0, pointerEvents: 'none' }} />
            {sheet}
            <Box ref={rowPull.setCopy} className="h5-switcher-row-copy" aria-hidden="true" sx={{ position: 'absolute', top: 0, left: -left, width: 0, opacity: 0, pointerEvents: 'none' }} />
          </Box>
        </>
      ) : (
        <>
          {/* The scrim: the drawer's 32% black over the terminal area; a tap on it closes the sheet. */}
          <Fading in appear timeout={motion}>
            <Box ref={scrimRef} className="h5-switcher-scrim" onClick={close} sx={{ position: 'absolute', inset: 0, bgcolor: 'rgba(0, 0, 0, 0.32)' }} />
          </Fading>
          {/* The sheet rises from the bottom (MUI's standard sheet motion); with reduced motion it fades in. */}
          <Box className="h5-switcher-pull" sx={{ position: 'absolute', left: left - area.left, bottom: 0, width }}>
            {reduced ? <SoftFade in appear>{sheet}</SoftFade> : <Slide in appear direction="up" timeout={motion}>{sheet}</Slide>}
          </Box>
        </>
      )}
    </Box>
  );
  return createPortal(content, document.body);
}
