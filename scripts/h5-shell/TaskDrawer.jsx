import React, { useEffect, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import InputAdornment from '@mui/material/InputAdornment';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import { alpha, getOverlayAlpha } from '@mui/material/styles';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import ButtonBase from '@mui/material/ButtonBase';
import TextField from './TextField.jsx';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { DialogError, DomIcon, Reveal, api, deviceParts, deviceText, t, terminalMark, useShared, keep } from './common.jsx';
import { writeShared } from './shared-store.mjs';
import { shortName, tagColor } from './task-order.mjs';
import { COMPACT, CUT_FIRST, ONE_LINE_ROW, ON_ROW_CAPTION, TOUCH, isCompact } from './theme.mjs';
import { switcherCards } from './recent-sessions.mjs';
import { Icon } from './Icons.jsx';
import { BackendBadge } from './BackendBadge.jsx';
import { NavRail } from './NavRail.jsx';
import { ArchivedTasks } from './ArchivedTasks.jsx';
import { RecentScreen, StartCommand, VersionSkewBanner } from './lazy-screens.jsx';
import { DRAG_SX, useListDrag } from './list-drag.jsx';
import { useListMotion } from './list-motion.mjs';
import { shallowEqual } from './store.mjs';
import { countRender, useStore, useStoreKeys } from './use-store.mjs';
import { menuDetail } from './usage-track.mjs';
import { kindName, kindOfSession } from './session-kind.mjs';
import { START_KEY, offeredStarts, resolveStart, startToStore } from './start-with.mjs';
import { choiceStep, chipsOf, stepChoice } from './new-session-backend.mjs';
import { BACKENDS as AGENT_BACKENDS, CHOICE_LABELS } from './agent-backend.mjs';
import { SEARCH_CAPTION, hitKey, hotIndex, keepTask, moveHot, searchHits, showCaption } from './search-nav.mjs';
import { REDUCED, usePulse } from './motion.mjs';
import { quietWord, sessionLook } from './session-look.mjs';
import { StateSquare, TileState } from './SessionIndicator.jsx';
import { screenDialog } from './screen-dialog.mjs';

const GLYPHS = { shell: '>_', claude: '✳' };
const CLAUDE_COLOR = '#d97757'; // Claude's own colour for its sparkle, on the session tiles and in the New session dialog

// The sessions under a task are its terminals. Every session row has "⋯" actions, under the selected task or any other.
const AGENT_NAMES = { claude: 'Claude' };

// The live state of a session (h5.js `sessionState`, from the pushed terminal activity): its words and colours (green running, orange needs you, grey
// idle; the tile's dot and ring follow session-look.mjs). The dot takes the main shade; the status line the light one, which reads better as text.
export const STATE_WORDS = { running: 'Running', waiting: 'Needs you', idle: 'Idle' };
export const STATE_TEXT = { running: 'success.light', waiting: 'warning.light', idle: 'text.secondary' };

// What a session row is: "Claude · Terminal", "Claude · Chat", "Shell notebook" or "Terminal" (the glyph of its tile shows it; screen
// readers get the words).
const kindOf = row => kindName(row) || (AGENT_NAMES[row.agent] ? `${AGENT_NAMES[row.agent]} terminal` : 'Terminal');

// What a session row says after its name, on the same line: only what its dot does not. The live state when the session is not idle ("Running",
// "Needs you"; every list says just that for a wait, whatever the question, and the header's chip and the request card say which kind), then the folder
// of a terminal that kept its own directory after the task's working directory changed (the full path is the row's tooltip).
// A shell notebook says what its shell does instead (`row.line`, h5.js `sessionRow`: "Notebook · Running cell 3", "Notebook · Idle").
function rowNote(row) {
  const state = row.line ? t(row.line) : row.status && row.status !== 'idle' ? t(STATE_WORDS[row.status]) : '';
  const folder = row.otherDir ? row.otherDir.replace(/\/+$/, '').split('/').pop() || row.otherDir : '';
  return [state, folder].filter(Boolean).join(' \u00B7 ');
}
// What a screen reader hears for the tile and the dot: what the session is, and "Session open", "Idle" or "Offline" (running and waiting are words on the line).
const quietSpoken = row => (row.offline ? 'Offline' : !row.line && row.status === 'idle' ? quietWord(sessionLook(row)) : '');
const rowSpoken = row => [t(kindOf(row)), quietSpoken(row) && t(quietSpoken(row))].filter(Boolean).join(', ');

// The selected row, a task or a session: the MD2 selected list item (primary at 12% with a 3px indicator at the left edge, drawn inside the row so it takes no width).
export const SELECTED_SX = theme => ({ bgcolor: alpha(theme.palette.primary.main, 0.12), boxShadow: `inset 3px 0 0 ${theme.palette.primary.main}` });
// The hover look of a whole row line (the tag, the name and the buttons), where a pointer can hover.
export const HOVER_SX = { '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover' } } };
// The buttons of a row on a computer appear while the pointer is over its line or the keyboard focus is inside it (`:focus-visible`, so a click that
// leaves the focus on the row does not keep them shown); they keep their place (opacity only), so nothing moves, and Tab still reaches them. On a touch
// screen they are always shown.
export const REVEAL_SX = {
  '& .h5-row-act': { opacity: 0, transition: 'opacity 120ms ease-out' },
  '&:hover .h5-row-act, &:has(:focus-visible) .h5-row-act': { opacity: 1 },
  [REDUCED]: { '& .h5-row-act': { transition: 'none' } },
  // Its own key, so it does not replace the row's own [TOUCH] rules when spread into them.
  [`${TOUCH} .h5-row-act`]: { opacity: 1 },
};

// Keeps the node in the visible part of the task list: when it appears, and when the visible area changes (the on-screen keyboard opens or closes;
// the sheet follows the visual viewport through --h5-height). With the focus inside it, the form of the focused field (with its outline) is kept in view.
function useInView(ref) {
  useEffect(() => {
    const show = () => {
      const node = ref.current;
      if (!node) return;
      const active = document.activeElement;
      const form = active && node.contains(active) ? active.closest('form') : null;
      (form && node.contains(form) ? form : node).scrollIntoView({ block: 'nearest' });
    };
    show();
    const viewport = window.visualViewport;
    if (!viewport) return undefined;
    viewport.addEventListener('resize', show);
    return () => viewport.removeEventListener('resize', show);
  }, [ref]);
}

// Escape in a name field closes it. preventDefault: the page does not pass the key on to the terminal (h5.js), and the sheet of a phone stays open.
const escapeCancels = ui => event => {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  ui.actions.menuCancel();
};

// The two create dialogs lie over the page like the task dialogs (TaskDialogs.jsx: a MUI Dialog, so the back gesture, Escape and a tap beside them close
// them), in the one dialog pattern of the theme ("One dialog pattern" in docs/design/page-dialogs.md). They fill only the visible area (--h5-height follows
// the visual viewport, h5.js `fitViewport`), so with the on-screen keyboard up the dialog sits above it; only the fields scroll while the title and the
// buttons stay. New session is a short centred dialog (16px margins on a phone, from the theme); New task, a longer form, is full screen on a phone. The
// focused field is kept in view when the keyboard opens or closes.
const CREATE_DIALOG_SX = { bottom: 'auto', height: 'var(--h5-height, 100%)' };
const DIALOG_FORM_SX = { display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' };
function useFocusedInView(open) {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!open || !viewport) return undefined;
    const show = () => {
      const active = document.activeElement;
      if (active && active.closest && active.closest('.MuiDialog-paper')) active.scrollIntoView({ block: 'nearest' });
    };
    viewport.addEventListener('resize', show);
    return () => viewport.removeEventListener('resize', show);
  }, [open]);
}

// The shortcut that opens the New session dialog for the task shown (h5.js, the capture-phase keydown after Cmd/Ctrl+K), shown in the title of the "+" and of the header's New session button (Header.jsx).
const APPLE = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '');
export const NEW_SESSION_KEYS = APPLE ? ' (⌘⇧O)' : ' (Ctrl+Shift+O)';
const optionId = index => `h5-new-session-option-${index}`;
// A key that belongs to an input method composing text: Enter and the arrows are left to it.
const composing = event => Boolean(event.nativeEvent && event.nativeEvent.isComposing) || event.keyCode === 229;

// The New session dialog of the "+" of a task, of "New session" in the empty terminal area and of Cmd/Ctrl+Shift+O (h5.js `addSession`, `menu.naming`): a compact
// palette (the owner's prototype, 2026-12-23): a one-line header (the title; the task and, when it is not this machine, its service), the optional name field, then
// one 36px row per kind (44px in touch input mode) and a one-line footer with key hints and Cancel. The first list is Claude, Terminal, Notebook (`pick` items): one
// is highlighted, Claude first. A kind carries its own options on its row: the backend as a segmented control on Claude (←→ in the empty name field too), the
// start command on Terminal ("+ Command", and a line under the row while it is highlighted: `StartCommand`, a chunk of its own, screen-start-command.jsx), and
// "Earlier ›" where a kind has earlier sessions. A kind that cannot be made is disabled with the reason on its line.
// The field takes the focus, as in the other dialogs (not in touch input mode); its placeholder says the name the highlighted kind would get. Up and Down in it
// move the highlight (wrapping) while the focus stays in the field (`aria-activedescendant`), and Enter makes a NEW session of the highlighted kind with the typed
// name (`menuPick`). Tab moves the focus into the choices, one stop (roving tabIndex); there Up and Down move the highlight with the focus, Enter makes the focused
// kind, Right Arrow opens the earlier sessions of a kind that has them, Shift+Tab goes back. While Terminal is highlighted, Tab in the name field goes to the
// start command first. A press (pointer, or Space on a focused choice) on a kind makes a NEW session at once, with the typed name; a press on a backend, on
// "+ Command" or on "Earlier ›" never creates one. A press does not move the focus or the highlight (the mousedown is prevented), so the rows cannot shift
// between press and release. The earlier list (Back, New …, the earlier sessions) replaces the kinds in the same place; Left Arrow or Back returns.
// While the session is being made nothing can be pressed and the dialog does not close; the row being made reads "Creating…" over a progress line. A failure, or
// a backend without a key (with "Open settings"), is one line under the rows.
const KIND_LABELS = { claude: 'Claude', shell: 'Terminal', notebook: 'Notebook' };
const SESSION_PAPER_SX = { width: 420, maxWidth: 'calc(100% - 32px)', m: 2, maxHeight: 'calc(100% - 32px)' };
const NAME_FIELD_SX = theme => ({
  flex: '0 0 auto',
  '& .MuiOutlinedInput-root': { height: 36, borderRadius: '4px 4px 0 0', bgcolor: alpha(theme.palette.common.white, 0.07), [TOUCH]: { height: 44 } },
  '& .MuiOutlinedInput-input': { py: 0, px: 1.5, height: '100%', boxSizing: 'border-box', fontSize: 14 },
  '& .MuiOutlinedInput-notchedOutline, & .Mui-focused .MuiOutlinedInput-notchedOutline, & .MuiOutlinedInput-root:hover .MuiOutlinedInput-notchedOutline': { border: 0, borderBottom: `1px solid ${theme.palette.divider}` },
  '& .MuiOutlinedInput-root.Mui-focused .MuiOutlinedInput-notchedOutline': { borderWidth: '0 0 1px', borderColor: theme.palette.primary.main },
});
// A text button at the end of a row ("Earlier ›", "+ Command"): a span, so the rows' buttons stay the choices; 44px in touch input mode.
const ROW_TEXT_SX = {
  flex: '0 0 auto', height: 28, minWidth: 56, px: 1, borderRadius: 1, justifyContent: 'flex-end', typography: 'caption', color: 'text.secondary', whiteSpace: 'nowrap',
  [TOUCH]: { height: 44 },
  '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover', color: 'text.primary' } },
  '&.Mui-focusVisible': { outline: '2px solid', outlineColor: 'text.primary', outlineOffset: '-2px' },
  '&.Mui-disabled': { opacity: 0.38 },
};

// The backend of the Claude row: text segments, 24px high; in touch input mode 28px with a 44px touch target.
function BackendSegments({ choice, busy, choose, onKeyDown }) {
  return (
    <Box id="h5-new-backend" role="radiogroup" aria-label={t('Backend for Claude')} sx={{ display: 'flex', flex: '0 0 auto', ml: 'auto', mr: 0.5 }}>
      {chipsOf(choice).map(chip => (
        <ButtonBase
          key={chip.id} component="span" id={`h5-new-backend-${chip.id}`} data-backend={chip.id} role="radio" aria-checked={chip.on ? 'true' : 'false'} tabIndex={chip.on ? 0 : -1} disabled={busy}
          translate={chip.id === 'official' ? undefined : 'no'} onClick={() => choose(chip.id)} onKeyDown={event => onKeyDown(event, chip.id)}
          sx={theme => ({
            height: 24, px: 1, typography: 'caption', whiteSpace: 'nowrap', border: 1, borderColor: 'divider', borderLeftWidth: 0, color: 'text.secondary',
            '&:first-of-type': { borderLeftWidth: 1, borderRadius: '8px 0 0 8px' }, '&:last-of-type': { borderRadius: '0 8px 8px 0' },
            ...(chip.on ? { bgcolor: alpha(theme.palette.primary.main, 0.24), color: 'primary.light', fontWeight: 500 } : {}),
            '&.Mui-focusVisible': { outline: '2px solid', outlineColor: 'text.primary', outlineOffset: '-2px' },
            '&.Mui-disabled': { opacity: 0.38 },
            [TOUCH]: { height: 28, minWidth: 44, '&::before': { content: '""', position: 'absolute', left: 0, right: 0, top: '50%', height: 44, transform: 'translateY(-50%)' } },
          })}
        >{chip.id === 'official' ? t(CHOICE_LABELS[chip.id]) : CHOICE_LABELS[chip.id]}</ButtonBase>
      ))}
    </Box>
  );
}

// One keycap of the footer and its words (no hints in touch input mode).
function KeyHint({ cap, label }) {
  return (
    <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
      <Box component="kbd" sx={{ minWidth: 18, height: 18, px: 0.5, boxSizing: 'border-box', textAlign: 'center', font: '11px/16px monospace', border: 1, borderColor: 'divider', borderBottomWidth: 2, borderRadius: 0.5 }}>{cap}</Box>
      <span>{t(label)}</span>
    </Box>
  );
}

export function NewSessionDialog({ state, ui }) {
  const menu = state.menu && state.menu.naming ? state.menu : null;
  const open = Boolean(menu);
  const [shown, setShown] = useState(menu); // what was last shown, kept while the dialog fades out
  if (menu && menu !== shown) setShown(menu);
  const view = menu || shown;
  useFocusedInView(open);
  // The highlighted choice (an index of view.items), for the list it was chosen in: a new list (another opening, a sub-list, Back) starts on its default again.
  const [highlight, setHighlight] = useState({ list: null, index: -1 });
  // The initial command, empty at every opening (h5.js clears its copy too).
  const [command, setCommand] = useState('');
  // The row being made: { index, line } (line: whether the command line was open at the press, which stays as it was while busy).
  const [making, setMaking] = useState(null);
  const wantCommandFocus = useRef(false); // "+ Command" was pressed: the field takes the focus once it is there
  const refocus = useRef(false); // the list was changed from a focused row: the focus goes to the highlighted one of the new list
  useEffect(() => { if (open) { setCommand(''); setMaking(null); wantCommandFocus.current = false; refocus.current = false; } }, [open]);
  const changeCommand = value => { setCommand(value); ui.actions.menuCommand(value); };
  const startCommand = (view && view.startCommand) || { on: false, note: '' };
  const busy = Boolean(view && view.busy);
  const close = () => { if (!busy) ui.actions.menuCancel(); };
  const touch = state.input === 'touch';
  const items = view ? view.items : [];
  const sub = view ? view.sub : null;
  const backIndex = sub ? items.findIndex(item => item.icon === 'back') : -1;
  // The order drawn: in an earlier list Back stands first.
  const order = items.map((item, index) => index);
  if (backIndex > 0) { order.splice(backIndex, 1); order.unshift(backIndex); }
  const picks = order.filter(index => {
    const item = items[index];
    return !item.disabled && (sub ? Boolean(item.icon) : item.pick);
  });
  const fallback = sub ? (picks.find(index => index !== backIndex) ?? picks[0] ?? -1) : (picks[0] ?? -1);
  const active = view && highlight.list === view.list && picks.includes(highlight.index) ? highlight.index : fallback;
  const activeItem = items[active];
  const setAt = index => setHighlight({ list: view.list, index });
  const step = delta => picks[(picks.indexOf(active) + delta + picks.length) % picks.length];
  const shellIndex = sub ? -1 : items.findIndex(item => item.icon === 'shell' && item.pick);
  const claudeIndex = sub ? -1 : items.findIndex(item => item.icon === 'claude');
  const lineWanted = shellIndex >= 0 && active === shellIndex;
  const lineOpen = busy && making ? making.line : lineWanted;
  // What a press or Enter on a choice does: a kind makes a session, an entry of an earlier list runs (New …, an earlier session, Back).
  const create = index => {
    if (busy) return;
    if (index < 0) { ui.actions.menuNameSubmit(); return; }
    const item = items[index];
    if (index !== backIndex) { setAt(index); setMaking({ index, line: lineOpen }); }
    if (item.pick) ui.actions.menuPick(index); else ui.actions.menuRun(index);
  };
  const plainKey = event => !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !composing(event);
  const arrow = event => (event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0);
  // The backend segments (first list only): ←→ in the empty name field, or on a segment, choose the next one; nothing is remembered until a session is created.
  const chipsShown = Boolean(view && !sub && view.backend);
  const chooseChip = (next, focus) => {
    if (busy || !chipsShown) return;
    ui.actions.menuBackend(next);
    if (focus) { const node = document.getElementById(`h5-new-backend-${next}`); if (node) node.focus(); }
  };
  const chipKey = (event, id) => {
    if (!plainKey(event)) return;
    if (choiceStep(event)) { event.preventDefault(); chooseChip(stepChoice(view.backend, choiceStep(event)), true); }
    else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); chooseChip(id); }
  };
  const openEarlier = index => { if (!busy) ui.actions.menuRun(index); };
  const goBack = () => { if (!busy && backIndex >= 0) ui.actions.menuRun(backIndex); };
  const fieldKey = event => {
    if (event.key === 'Tab' && !event.shiftKey && lineWanted) {
      const input = document.getElementById('h5-start-command-input');
      if (input && !input.disabled) { event.preventDefault(); input.focus(); }
      return;
    }
    if (!plainKey(event)) return;
    if (sub && event.key === 'ArrowLeft' && event.currentTarget.value === '' && backIndex >= 0) { event.preventDefault(); goBack(); return; }
    if (chipsShown && choiceStep(event) && event.currentTarget.value === '') { event.preventDefault(); chooseChip(stepChoice(view.backend, choiceStep(event))); return; }
    if (event.key === 'Enter') { event.preventDefault(); create(active); return; }
    if (arrow(event) && picks.length) { event.preventDefault(); setAt(step(arrow(event))); }
  };
  const optionKey = (event, index) => {
    if (!plainKey(event)) return;
    if (event.key === 'Enter') { event.preventDefault(); if (index === backIndex) refocus.current = true; create(index); return; }
    if (event.key === 'ArrowRight' && items[index] && items[index].more && !busy) { event.preventDefault(); refocus.current = true; openEarlier(index); return; }
    if (event.key === 'ArrowLeft' && sub && backIndex >= 0) { event.preventDefault(); refocus.current = true; goBack(); return; }
    if (arrow(event)) {
      event.preventDefault();
      const next = step(arrow(event));
      setAt(next);
      const node = document.getElementById(optionId(next));
      if (node) node.focus();
    }
  };
  const list = view ? view.list : 0;
  useEffect(() => {
    if (!refocus.current || active < 0) return;
    refocus.current = false;
    const node = document.getElementById(optionId(active));
    if (node) node.focus();
  }, [list, active]);
  useEffect(() => { // the highlight of a long earlier list stays in view while the arrows move it from the name field
    const node = sub && active >= 0 ? document.getElementById(optionId(active)) : null;
    if (node) node.scrollIntoView({ block: 'nearest' });
  }, [sub, active]);
  const kind = sub === 'Shell notebook' ? 'notebook' : activeItem && activeItem.icon;
  const hint = view ? (kind === 'notebook' ? view.notebookName : view.defaultName) : '';
  const commandPreview = command.trim().replace(/\s*\n\s*/g, ' \u23CE ');
  const keyName = view && view.keyMissing && AGENT_BACKENDS[view.keyMissing] ? AGENT_BACKENDS[view.keyMissing].badge : '';

  const renderRow = index => {
    const item = items[index];
    const on = picks.includes(index) && index === active;
    const option = picks.includes(index);
    const raw = item.kind === 'raw';
    const isShell = index === shellIndex;
    const beingMade = busy && making && making.index === index;
    const label = !sub && KIND_LABELS[item.icon] ? t(KIND_LABELS[item.icon]) : raw ? item.label : t(item.label);
    const note = item.disabled || sub || item.icon === 'notebook' ? item.note : '';
    return (
      <React.Fragment key={`${index}:${item.label}`}>
        <Box
          className="h5-choice-row" role="presentation" onMouseDown={event => event.preventDefault()}
          sx={[{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end', position: 'relative', flex: '0 0 auto', minHeight: 36, pr: 1, [TOUCH]: { minHeight: 44 } }, on ? SELECTED_SX : HOVER_SX]}
        >
          <ListItemButton
            component="button" type="button" selected={on} disabled={busy || item.disabled}
            className={[item.kind === 'danger' ? 'danger' : '', on ? 'h5-choice-on' : ''].filter(Boolean).join(' ') || undefined}
            onClick={() => create(index)} data-track="h5-menu-action" data-track-detail={menuDetail(item)}
            {...(option ? {
              id: optionId(index), role: 'option', 'aria-selected': on ? 'true' : 'false', tabIndex: on ? 0 : -1,
              onKeyDown: event => optionKey(event, index), onFocus: () => { if (!on) setAt(index); },
            } : {})}
            sx={{
              flex: '1 1 auto', alignSelf: 'stretch', minWidth: 0, minHeight: 36, py: 0, pl: 2, pr: 1, border: 0, textAlign: 'left', typography: 'body2', gap: 1, [TOUCH]: { minHeight: 44 },
              color: item.kind === 'danger' ? 'error.light' : 'text.primary',
              // The row carries the highlight and the hover (its controls are part of it); the focus ring stands inside the button.
              '&.Mui-selected, &.Mui-selected:hover, &.Mui-selected.Mui-focusVisible, &:hover': { bgcolor: 'transparent' },
              '&:focus-visible, &.Mui-focusVisible': { outline: '2px solid', outlineColor: 'text.primary', outlineOffset: '-2px' },
              ...(beingMade ? { '&.Mui-disabled': { opacity: 1 } } : {}),
            }}
          >
            {item.icon && !(sub && raw) ? <ChoiceMark icon={item.icon} /> : <Box component="span" sx={{ flex: '0 0 auto', width: 20 }} />}
            <Box
              component="span" className="h5-choice-label" id={beingMade ? 'h5-new-session-busy' : undefined} role={beingMade ? 'status' : undefined} title={raw ? keep(item.label) : undefined}
              sx={raw ? { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } : { flex: '0 0 auto', whiteSpace: 'nowrap', fontWeight: 500 }}
            >
              {beingMade ? t('Creating\u2026') : label}
              {sub && item.backend ? <BackendBadge backend={item.backend} sx={{ ml: 1, verticalAlign: 'middle' }} /> : null}
            </Box>
            {note ? <Typography component="span" className="h5-choice-note" variant="caption" color="text.secondary" translate="no" sx={{ minWidth: 0, ...(raw ? { flex: '0 0 auto', maxWidth: '60%', ml: 'auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } : { flex: '0 1 auto', overflowWrap: 'anywhere' }) }}>{note}</Typography> : null}
          </ListItemButton>
          {index === claudeIndex && chipsShown ? <BackendSegments choice={view.backend} busy={busy} choose={id => { chooseChip(id); setAt(index); }} onKeyDown={chipKey} /> : null}
          {isShell && !lineOpen ? (
            <ButtonBase
              component="span" id="h5-start-command-toggle" role="button" tabIndex={-1} disabled={busy} aria-expanded="false" aria-controls="h5-start-command"
              title={commandPreview || undefined} translate={commandPreview ? 'no' : undefined}
              onClick={() => { wantCommandFocus.current = true; setAt(index); }}
              sx={[ROW_TEXT_SX, { ml: 'auto', ...(commandPreview ? { fontFamily: 'monospace', display: 'block', flex: '0 1 auto', minWidth: 0, maxWidth: 200, lineHeight: '28px', overflow: 'hidden', textOverflow: 'ellipsis', [TOUCH]: { height: 44, lineHeight: '44px' } } : {}) }]}
            >{commandPreview || `+ ${t('Command')}`}</ButtonBase>
          ) : null}
          {item.more ? (
            <ButtonBase
              component="span" className="h5-choice-earlier" role="button" tabIndex={-1} disabled={busy || item.disabled} aria-label={t('Earlier sessions')} title={t('Earlier sessions')} aria-haspopup="listbox"
              onClick={() => openEarlier(index)} sx={[ROW_TEXT_SX, { ml: index === claudeIndex && chipsShown ? 0 : 'auto' }]}
            >{t('Earlier')} {'\u203A'}</ButtonBase>
          ) : null}
          {beingMade ? <LinearProgress aria-label={t('Creating\u2026')} sx={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 2 }} /> : null}
        </Box>
        {isShell ? (
          // The room of the line is made at once (and kept while its chunk loads) and fades in ("The page's own motion" in docs/design/page-motion.md).
          <Reveal in={lineOpen} unmountOnExit>
            <Box id="h5-start-command-slot" sx={[{ display: 'flow-root', minHeight: 40, [TOUCH]: { minHeight: 52 } }, ...(on ? [SELECTED_SX] : [])]}>
              <StartCommand
                ui={ui} value={command} change={changeCommand} support={startCommand} busy={busy} touch={touch} wanted={wantCommandFocus}
                run={() => create(shellIndex)}
              />
            </Box>
          </Reveal>
        ) : null}
      </React.Fragment>
    );
  };

  return (
    <Dialog id="h5-new-session" open={open} onClose={close} fullWidth maxWidth={false} aria-labelledby="h5-new-session-title" sx={CREATE_DIALOG_SX} slotProps={{ paper: { sx: SESSION_PAPER_SX } }}>
      {view ? (
        <Box component="form" id="h5-new-name" className="h5-menu-name" autoComplete="off" sx={[DIALOG_FORM_SX, { pt: 2 }]} onSubmit={event => { event.preventDefault(); create(active); }}>
          <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 2, px: 2, mb: 1.5, flex: '0 0 auto' }}>
            <Typography id="h5-new-session-title" component="h2" variant="subtitle1" sx={{ flex: '0 0 auto', fontWeight: 500 }}>{t('New session')}</Typography>
            <Typography component="p" variant="caption" color="text.secondary" translate="no" sx={{ flex: '1 1 auto', minWidth: 0, textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              <span id="h5-new-session-task">{view.taskTitle}</span>
              {view.service ? <> {'\u00B7'} <span id="h5-new-session-service">{view.service}</span></> : null}
            </Typography>
          </Box>
          <DialogContent sx={{ p: 0, flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <Box sx={{ px: 2, flex: '0 0 auto' }}>
              <TextField
                id="h5-new-name-input" key={view.task} name="name" size="small" fullWidth autoFocus={!touch} defaultValue={view.name}
                placeholder={hint ? `${t('Name (optional)')} \u00B7 ${hint}` : t('Name (optional)')} disabled={busy}
                onChange={event => ui.actions.menuName(event.target.value)} onKeyDown={fieldKey} sx={NAME_FIELD_SX}
                slotProps={{ htmlInput: {
                  maxLength: 40, enterKeyHint: 'go', autoCapitalize: 'off', spellCheck: false, 'aria-label': t('Name (optional)'),
                  ...(active >= 0 ? { role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'h5-term-menu-actions', 'aria-autocomplete': 'none', 'aria-activedescendant': optionId(active) } : {}),
                } }}
              />
            </Box>
            <Box id="h5-term-menu-actions" className="h5-menu-actions" role={active >= 0 ? 'listbox' : 'group'} aria-label={t(sub || 'New session')} sx={{ display: 'flex', flexDirection: 'column', flex: '0 0 auto', mt: 1 }}>
              {order.map(renderRow)}
            </Box>
            {view.error ? <Typography id="h5-new-session-error" role="alert" variant="caption" component="p" sx={{ px: 2, mt: 1, color: 'error.light', overflowWrap: 'anywhere' }}>{view.error}</Typography> : null}
            {keyName ? (
              <Box id="h5-key-missing" role="alert" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, px: 2, mt: 0.5, color: 'error.light', typography: 'caption' }}>
                <span id="h5-key-missing-text">{t(`${keyName} key missing`)} {'\u00B7'} {t('Nothing was created.')}</span>
                <Button id="h5-key-missing-settings" size="small" disabled={busy} onClick={() => ui.actions.menuKeySettings()} sx={{ ml: 'auto' }}>{t('Open settings')}</Button>
              </Box>
            ) : null}
          </DialogContent>
          <DialogActions sx={{ px: 2, pt: 1, pb: 2, flex: '0 0 auto' }}>
            {active >= 0 ? (
              <Box id="h5-new-session-keys" sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 1, rowGap: 0.5, minWidth: 0, mr: 'auto', typography: 'caption', color: 'text.secondary', [TOUCH]: { display: 'none' } }}>
                <KeyHint cap={'\u21B5'} label={active === backIndex ? 'Back' : 'Create'} />
                <KeyHint cap={'\u2191\u2193'} label="Choose" />
                {sub && backIndex >= 0 ? <KeyHint cap={'\u2190'} label="Back" /> : null}
                {chipsShown && active === claudeIndex ? <KeyHint cap={'\u2190\u2192'} label="Backend" /> : null}
                {lineWanted ? <KeyHint cap="Tab" label="Command" /> : null}
                <KeyHint cap="Esc" label="Close" />
              </Box>
            ) : null}
            <Button id="h5-term-menu-cancel" className="h5-menu-cancel" size="small" disabled={busy} onClick={close} sx={{ flex: '0 0 auto', minWidth: 0, px: 1, mr: -1 }}>{t('Cancel')}</Button>
          </DialogActions>
        </Box>
      ) : null}
    </Dialog>
  );
}

// The mark at the start of a row of the New session dialog, 20px wide: the agent's mark as on the session tiles (Claude's sparkle in its colour), `>_` for a
// plain terminal, the flask of a shell notebook, a chevron for Back. The two text marks are drawn by CSS (`data-glyph`), so a row's text is only its words.
function ChoiceMark({ icon }) {
  const glyph = icon === 'shell' || icon === 'claude' ? GLYPHS[icon] : '';
  const mark = icon === 'back' ? <Icon name="back" size={16} /> : icon === 'notebook' ? <Icon name="notebook" size={18} /> : glyph ? null : <DomIcon make={terminalMark(icon)} />;
  return (
    <Box
      component="span" className="h5-choice-mark" data-mark={icon} data-glyph={glyph || undefined} aria-hidden="true"
      sx={{
        flex: '0 0 auto', width: 20, display: 'inline-flex', justifyContent: 'center', color: icon === 'claude' ? CLAUDE_COLOR : 'text.secondary',
        '&[data-glyph]::before': { content: 'attr(data-glyph)', fontFamily: 'monospace', fontWeight: 600, fontSize: icon === 'claude' ? 16 : 12, lineHeight: '20px' },
      }}
    >
      {mark}
    </Box>
  );
}

// The rename field, in place of the row being renamed (same place, indentation and height). Enter or Save keeps the name; Escape cancels; leaving the field
// saves a changed, non-empty name (an unchanged or empty one is dropped). The Save button does not take the focus (its pointerdown is cancelled), so pressing it does not first cancel through the blur.
export function RenameRow({ menu, ui, row }) {
  const ref = useRef(null);
  useInView(ref);
  useEffect(() => {
    const input = ref.current && ref.current.querySelector('input');
    if (input) { input.focus({ preventScroll: true }); input.select(); }
  }, []);
  const keep = event => event.preventDefault();
  // One decision per field: Enter, Escape and the blur that closing the field may cause must not act twice (no double save, no save after Escape).
  const settled = useRef(false);
  const leave = event => {
    if (settled.current) return;
    settled.current = true;
    const value = String(event.target.value || '').trim();
    if (!value || value === String(menu.renameValue || '').trim()) { ui.actions.menuCancel(); return; }
    Promise.resolve(ui.actions.menuRename(value)).finally(() => { settled.current = false; }); // a failed save leaves the field open: it can be tried again
  };
  return (
    <Box
      ref={ref} component="form" id="h5-term-rename" className="h5-menu-rename" autoComplete="off"
      onSubmit={event => {
        event.preventDefault();
        if (settled.current) return;
        settled.current = true;
        Promise.resolve(ui.actions.menuRename(new FormData(event.currentTarget).get('title'))).finally(() => { settled.current = false; });
      }}
      sx={theme => ({ display: 'flex', alignItems: 'center', gap: 0.5, minHeight: 40, pl: 0.5, [TOUCH]: { gap: 1 }, borderRadius: 2, ...(row.current ? SELECTED_SX(theme) : {}) })}
    >
      <TextField
        id="h5-term-rename-input" name="title" size="small" fullWidth defaultValue={menu.renameValue} onKeyDown={event => { if (event.key === 'Escape') settled.current = true; escapeCancels(ui)(event); }} onBlur={leave}
        slotProps={{ input: { sx: { typography: 'body2' } }, htmlInput: { maxLength: 40, enterKeyHint: 'done', 'aria-label': t('Terminal name') } }}
      />
      <Button type="submit" variant="contained" size="small" onPointerDown={keep} onMouseDown={keep} sx={{ flex: '0 0 auto', minHeight: 40 }}>{t('Save')}</Button>
    </Box>
  );
}

// The sessions under a task: its terminals. Every session row has "⋯" actions, for the task the row is under. With `sessions.movable` (h5.js: the
// service saves the order and the task has two or more terminals) a terminal row is held to drag it among the task's own rows (`SESSION_DRAG`); while a
// row of the list is being renamed, none of them moves. The rows never select text or show the touch callout, so a long press is only the drag.
const HELD_ROW_SX = { userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none' };
// The state words of a row that are never cut, the session's name giving way: "Needs you" in every layout, "Running" too in a computer's compact list
// ("The compact layout" in docs/design/page-task-list.md).
const wholeState = (row, compact) => (!row.line && row.status && (row.status === 'waiting' || (compact && row.status !== 'idle')) ? t(STATE_WORDS[row.status]) : '');
function Sessions({ ui, taskId, sessions, menu, drag, hot, compact }) {
  const renaming = Boolean(menu && menu.rename && menu.rename.task === taskId);
  const movable = row => Boolean(sessions.movable && !renaming && row.kind === 'terminal');
  return (
    <List className="h5-terminal-list" data-task={taskId} role="group" aria-label={keep(sessions.label)} dense disablePadding sx={compact ? BAND_SESSIONS_SX : { ml: 2, mr: 0.5, pb: 0.5 }}>
      {sessions.note ? <Typography className="h5-peek-note" variant="body2" color="text.secondary" sx={{ px: 1, py: 0.75 }}>{t(sessions.note)}</Typography> : null}
      {sessions.rows.map(row => {
        const whole = wholeState(row, compact);
        const folder = whole && row.otherDir ? row.otherDir.replace(/\/+$/, '').split('/').pop() || row.otherDir : '';
        const note = whole ? folder : rowNote(row);
        return (
        <React.Fragment key={`${row.kind}:${row.id}`}>
        {row.more && menu && menu.rename && menu.rename.task === taskId && menu.rename.kind === row.kind && menu.rename.id === row.id ? <RenameRow menu={menu} ui={ui} row={row} /> : (
        <Box
          className="h5-terminal-row" data-hot={hot && hot === hitKey(taskId, row) ? 'true' : undefined} data-session={row.kind === 'terminal' ? row.id : undefined} data-status={row.status || undefined} data-waiting={row.waiting || undefined} data-interrupted={row.interrupted ? 'true' : undefined} data-movable={movable(row) ? 'true' : undefined} {...(movable(row) && drag ? drag.hold() : {})}
          sx={theme => ({ display: 'flex', alignItems: 'center', gap: 0.5, pr: 0.5, [TOUCH]: { gap: 1, pr: 0 }, borderRadius: 2, ...(row.current || (hot && hot === hitKey(taskId, row)) ? SELECTED_SX(theme) : HOVER_SX), ...REVEAL_SX, ...HELD_ROW_SX })}
        >
          <ListItemButton
            component="button" className="h5-terminal-main" aria-current={row.current ? 'true' : undefined} data-chat={row.ui === 'chat' ? `${taskId}|${row.id}` : undefined}
            selected={row.current} onClick={() => ui.actions.openRow(taskId, row)}
            sx={{ flex: '1 1 auto', minWidth: 0, minHeight: ONE_LINE_ROW.height, py: 0, pl: 1, pr: 0.5, borderRadius: 2, gap: 1, textAlign: 'left', '&:hover, &.Mui-selected, &.Mui-selected:hover': { bgcolor: 'transparent' }, [TOUCH]: { minHeight: ONE_LINE_ROW.touchHeight } }}
          >
            <SessionKindIcon agent={row.kind === 'terminal' ? kindOfSession(row) : null} title={t(kindOf(row))} size={ONE_LINE_ROW.tile}>
              {/* The state is the tile's border. */}
              <TileState look={sessionLook(row)} />
            </SessionKindIcon>
            <Box component="span" sx={VISUALLY_HIDDEN}>{`${rowSpoken(row)}, `}</Box>
            {/* One line: the name keeps its room, the note after it takes what is left and is cut first. */}
            <Box component="span" sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'center', gap: 0.75, whiteSpace: 'nowrap' }}>
              <Box component="span" className="h5-terminal-name" translate="no" sx={{ flex: '0 1 auto', minWidth: 0, typography: 'body2', fontWeight: row.current ? 500 : 400, overflow: 'hidden', textOverflow: 'ellipsis' }}>{row.title}</Box>
              {/* The blue tag of a Claude session on another backend (DeepSeek), after its name. */}
              <BackendBadge backend={row.backend} />
              {whole ? <Box component="span" className="h5-terminal-state" sx={{ ...ON_ROW_CAPTION, flex: '0 0 auto', typography: 'caption', color: STATE_TEXT[row.status] }}>{whole}</Box> : null}
              {note || row.interrupted ? (
                <Box component="span" sx={CUT_FIRST.slot}>
                <Box component="span" className="h5-terminal-sub" title={row.otherDir ? `${t('Directory')}: ${row.otherDir}` : undefined} sx={{ ...ON_ROW_CAPTION, ...CUT_FIRST.text, typography: 'caption', color: row.status && !whole ? STATE_TEXT[row.status] : 'text.secondary' }}>
                  {note}
                  {/* A restart cut this session off and the person has not opened it since ("Telling the person" in docs/design/terminals.md). */}
                  {row.interrupted ? <Box component="span" className="h5-terminal-interrupted" sx={{ color: 'text.secondary' }}>{note ? ' \u00B7 ' : ''}{t('Interrupted by a restart')}</Box> : null}
                </Box>
                </Box>
              ) : null}
            </Box>
          </ListItemButton>
          {row.more ? (
            <IconButton className="h5-terminal-more h5-row-act" size="small" sx={{ p: 0.5 }} aria-label={t('Terminal actions')} title={t('Terminal actions')} aria-haspopup="menu" onClick={event => ui.actions.rowMore(taskId, row, event.currentTarget)}>
              <Icon name="taskMore" size={20} />
            </IconButton>
          ) : null}
        </Box>)}
        </React.Fragment>
        );
      })}
    </List>
  );
}

// The tile that says what a session is: the Claude mark, the flask of a shell notebook (self-drawn, Icons.jsx), or `>_` for a plain
// shell. Also the cards of the session switcher (Switcher.jsx) and the Recent tab.
export function SessionKindIcon({ agent, title, size = 28, children }) {
  const small = size < 28; // the 20px tile of a one-line row: a smaller corner and `>_` scaled with it
  return (
    <Box component="span" className={`h5-terminal-icon ${agent || 'shell'}`} aria-hidden="true" title={title} sx={{ position: 'relative', flex: `0 0 ${size}px`, width: size, height: size, borderRadius: small ? 0.5 : 1.5, bgcolor: 'action.hover', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', typography: 'caption', fontFamily: 'monospace', ...(small ? { fontSize: agent === 'claude' ? 13 : 10, lineHeight: 1 } : {}), color: agent === 'claude' || agent === 'claude-chat' ? CLAUDE_COLOR : 'text.secondary', '& svg': { width: Math.round(size * 0.64), height: Math.round(size * 0.64) } }}>
      {agent === 'claude-chat' ? <Icon name="chatSession" size={Math.round(size * 0.64)} /> : agent === 'notebook' ? <Icon name="notebook" size={Math.round(size * 0.64)} /> : agent ? <DomIcon make={terminalMark(agent)} /> : GLYPHS.shell}
      {children}
    </Box>
  );
}

// The engine tag of a task (the pill): the device's engine name cut to 8 characters (the full name, "Offline" and why its tasks cannot be moved are the
// `title`), in the colour its instance id gives it on every client (task-order.mjs). An offline device's tag is muted (dashed, disabled text). With the
// task's sessions open (`expanded`) the tag shows it in the same width: its 1px border takes the tag's own colour (solid; the text colour for an
// offline tag) and the tint gets stronger.
export function DeviceTag({ device, unplaced, expanded, plain = false }) {
  const parts = deviceParts(device);
  const { index, color, background, open } = tagColor(device.instanceId);
  const title = [deviceText(device), device.offline ? t('Offline') : '', unplaced ? t('Its tasks can be moved once this device is updated') : ''].filter(Boolean).join(' · ');
  const marked = expanded && !plain; // a computer's task line says "open" with its chevron: its tag stays plain
  const look = device.offline
    ? (marked ? { color: 'text.secondary', bgcolor: 'action.selected', borderColor: 'text.secondary', borderStyle: 'dashed' }
      : { color: 'text.disabled', bgcolor: 'transparent', borderColor: 'divider', borderStyle: 'dashed' })
    : (marked ? { color, bgcolor: open, borderColor: color } : { color, bgcolor: background, borderColor: 'transparent' });
  return (
    <Box
      component="span" className="h5-device-tag" data-source={device.key} data-color={index} data-offline={device.offline ? 'true' : undefined}
      data-expanded={expanded ? 'true' : undefined} title={title} translate="no"
      sx={{
        flex: '0 0 auto', display: 'inline-block', boxSizing: 'border-box', maxWidth: 104, height: 20, px: 0.75, borderRadius: 10, border: 1,
        fontSize: 11, fontWeight: 600, lineHeight: '18px', letterSpacing: 0, textTransform: 'none', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        ...look,
      }}
    >
      {device.local && !device.name ? parts.name /* "This machine" of an older server: a short word, never cut */ : shortName(parts.name)}
    </Box>
  );
}

// Sorting the list (h5.js "Task order"). A row that can be moved is picked up two ways. Its engine tag at the left edge (`TaskTag`) drags at once: with a
// mouse after a move of 4px; a finger needs no long press (the tag has `touch-action: none`, so it never scrolls the list) and starts after 4px too; a
// plain tap or click on the tag (no drag started) opens or closes the task's sessions, like a tap on the row. The rest of the row's line (`.h5-task-head`,
// not its "⋯" and "+") is held, like a session row: a finger held still for HOLD_MS picks the task up (a short vibration); a finger that moves more than
// HOLD_SLOP_PX before that scrolls the list, and a short tap opens or closes the task as before; a release after the hold opens nothing (its click is
// swallowed). The line keeps `touch-action: auto` and never selects text or shows the touch callout or the context menu while pressed. A mouse picks the
// task up after HOLD_MS or a move of DRAG_MOVE_PX; a plain click opens or closes it, and the click after a drag is swallowed. From the keyboard the tag
// is a button: Space or Enter picks the task up, Up and Down move it, Space or Enter drops it and Escape (or leaving the tag) puts it back; a live region
// says where it is. The row button stays the keyboard's way to open and close the task.
// While dragging, a copy of the row floats under the pointer, its place in the list is an empty slot of the same height, and the other rows slide out of
// the way (transforms only: the rows are measured once when the drag starts, and nothing is laid out again per frame). Near the top or the bottom edge the
// list scrolls. The drop asks h5.js to move the task (`reorderTask`: before the task now after the slot, or after the last one), which saves the whole
// order; the copy settles into the slot. The rows are the ones shown, so with a search on, a task goes next to the tasks it was dropped between.
// Every other change of the order (a menu move, a newer order from the server, a save that failed and moved back) slides the rows to their new places
// too (FLIP, in `useListDrag`'s layout effect: each row, open or closed, slides by the difference of its own top, so rows with session lists of other
// heights land right, and a change that comes while the last one still slides starts from where the rows are seen). `prefers-reduced-motion: reduce`
// makes every move instant.
// The sessions of a task are sorted the same way (h5.js "Session order"), within their own task only (`SESSION_DRAG`): the whole row is the grip, but it has
// to be held. A finger held still for HOLD_MS picks the row up (a short vibration where the phone has one); a finger that moves more than HOLD_SLOP_PX
// before that is scrolling the list, and a short tap opens the session as before. The row keeps `touch-action: auto`, so the list scrolls from it; once the
// row is picked up, the list's touchmove is cancelled instead (a non-passive listener, which iOS Safari needs too). A mouse picks the row up after HOLD_MS
// or a move of DRAG_MOVE_PX; a plain click opens the session, and the click after a drag (or a hold) is swallowed. The copy stays inside the task's own
// rows. The "⋯" of a session row offers Move up and Move down for the keyboard (h5.js).
// The hook, its timings and the drag styles are shared with the T-Attention list (list-drag.jsx).
// What differs between the two lists that are sorted by dragging. `rows`: the rows the slides follow; `key`: a row's name; `group`: rows move only among
// the rows of their own group; `peers`: the rows a picked one moves among; `head`: the part that is copied; `clamp`: the copy stays inside its peers;
// `hold`: a press on the grip must be held (or, with a mouse, moved) to pick the row up (a row's `hold()` props always must); `ignore`: the controls of a
// held row that never start a drag; `drop`: the row was dropped somewhere else.
const TASK_DRAG = {
  rows: list => [...list.querySelectorAll('.h5-task[data-ref]')],
  key: el => el.dataset.ref,
  group: () => '',
  row: handle => handle.closest('.h5-task'),
  peers: list => [...list.querySelectorAll('.h5-task[data-movable="true"]')],
  head: row => row.querySelector('.h5-task-head') || row,
  floatClass: 'h5-task-float',
  clamp: false,
  hold: false, // the tag drags at once; the row's line is held (`hold()` on `.h5-task-head`)
  ignore: '.h5-task-tag, .h5-task-more, .h5-task-add, input, textarea',
  focus: (list, ref) => [...list.querySelectorAll('.h5-task[data-movable="true"]')].find(el => el.dataset.ref === ref)?.querySelector('button.h5-task-tag') || null,
  dragging: (ui, on) => ui.actions.taskDragging(on),
  tap: (ui, ref) => ui.actions.toggleTask(ref),
  drop: (ui, s, others) => {
    const after = s.index >= others.length;
    const target = (after ? others[others.length - 1] : others[s.index]).ref;
    ui.actions.reorderTask(s.ref, target, after);
  },
};
const sessionsOf = row => row.closest('.h5-terminal-list');
// The rows of the list motion: the tasks, the sessions under them (a session row moves with its task) and the Archived section after them (it slides
// with the last tasks instead of jumping under them).
const LIST_ROWS = '.h5-task[data-ref], .h5-terminal-list[data-task] > .h5-terminal-row[data-session], #h5-archived';
const listRowKey = el => (el.id === 'h5-archived' ? 'archived' : el.classList.contains('h5-task') ? `t\n${el.dataset.ref}` : `s\n${sessionsOf(el).dataset.task}\n${el.dataset.session}`);
const SESSION_DRAG = {
  rows: list => [...list.querySelectorAll('.h5-terminal-list[data-task] > .h5-terminal-row[data-session]')],
  key: el => `${sessionsOf(el).dataset.task}\n${el.dataset.session}`,
  group: el => sessionsOf(el).dataset.task,
  row: handle => handle.closest('.h5-terminal-row'),
  peers: (list, row) => [...sessionsOf(row).querySelectorAll(':scope > .h5-terminal-row[data-movable="true"]')],
  head: row => row,
  floatClass: 'h5-task-float h5-session-float',
  clamp: true,
  hold: true,
  focus: () => null,
  dragging: (ui, on) => ui.actions.sessionDragging(on),
  tap: null, // a tap is the row's own click: it opens the session
  drop: (ui, s, others, say) => {
    const ids = others.map(item => item.el.dataset.session);
    ids.splice(s.index, 0, s.rows[s.from].el.dataset.session);
    ui.actions.reorderSessions(sessionsOf(s.rows[s.from].el).dataset.task, ids);
    say(t(`Moved to position ${s.index + 1} of ${s.rows.length}`));
  },
};

// The engine tag is the one control at the left edge of a task row (`TaskTag`): it names the device, shows whether the task is open, and is the drag
// grip. It is as wide as its pill and as tall as the row, so on a touch screen its target is 44px tall (the row is 44px), and the hit area (`::after`)
// reaches 6px past the pill on each side (into the list's padding and over the gap), and is at least 44px wide for a short name, so the row is no taller
// and nothing is added to its width. A tag that can be dragged is a button with `touch-action: none` (only the tag: the list scrolls everywhere else) and
// the grab cursor; its keyboard focus rings the pill. A tag that cannot be dragged (an Engine with no instance id yet, or no sorting) is a plain span; a
// tap on it still opens or closes the task.
const TAG_SX = {
  flex: '0 0 auto', alignSelf: 'stretch', position: 'relative', zIndex: 1, display: 'inline-flex', alignItems: 'center', minWidth: 0, maxWidth: 104,
  m: 0, p: 0, border: 0, borderRadius: 1, bgcolor: 'transparent', color: 'inherit', font: 'inherit', cursor: 'pointer',
  userSelect: 'none', WebkitUserSelect: 'none', WebkitTapHighlightColor: 'transparent',
  '&::after': { content: '""', position: 'absolute', inset: '0 -4px 0 -4px' },
  [TOUCH]: { '&::after': { inset: 'auto', top: 0, bottom: 0, left: '50%', width: 'max(calc(100% + 12px), 44px)', transform: 'translateX(-50%)' } },
};
const GRIP_SX = {
  ...TAG_SX, cursor: 'grab', touchAction: 'none', WebkitTouchCallout: 'none',
  '&:focus-visible': { outline: 'none' },
  '&:focus-visible > .h5-device-tag': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 },
};
function TaskTag({ task, ui, drag, plain }) {
  const tag = <DeviceTag device={task.device} unplaced={task.unplaced} expanded={task.expanded} plain={plain} />;
  if (task.movable) {
    return (
      <Box
        component="button" type="button" className="h5-task-tag" aria-roledescription="sortable"
        aria-label={t(`${keep(deviceParts(task.device).name)}, drag to reorder`)} {...drag.grip(task)} sx={GRIP_SX}
      >
        {tag}
      </Box>
    );
  }
  return <Box component="span" className="h5-task-tag" onClick={() => ui.actions.toggleTask(task.ref)} sx={TAG_SX}>{tag}</Box>;
}
export const VISUALLY_HIDDEN = { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' };

// One info line per offline service that still has rows in the list ("Tasks of an offline engine" in docs/design/failover-and-one-login.md).
function OfflineNotes({ names }) {
  if (!names || !names.length) return null;
  return names.map(name => (
    <Alert
      key={name} severity="info" variant="standard" className="h5-offline-note" icon={<Icon name="infoCircle" size={18} />}
      sx={{ mx: 0.5, mb: 1, typography: 'body2', overflowWrap: 'anywhere' }}
    >{t(`${keep(name)} is offline. Its tasks are shown as they were and open again when it is back.`)}</Alert>
  ));
}

function Tasks({ taskList, rename, searching, ui, query, drag, sessionDrag, hot, compact }) {
  const { note, tasks } = taskList;
  if (note) return <Typography className="h5-list-note" color="text.secondary" sx={{ py: 3, textAlign: 'center' }}>{t(note)}</Typography>;
  const notes = <OfflineNotes key="offline-notes" names={taskList.offline} />;
  const needle = query.trim().toLowerCase();
  // A search keeps the tasks whose name matches, or that have a matching session: h5.js reads the sessions of every task for it and opens the ones that match
  // (`searchTasks`), so a task that was closed shows with its matching session.
  const keep = task => keepTask(task, needle);
  // One flat list in the shared order (h5.js `renderTasks`): no section per device and no group titles; a search keeps that order.
  const shown = (tasks || []).filter(keep);
  // While the sessions are still being read, the answer is not known yet: it does not say that nothing matches.
  if (needle && !shown.length) return <>{notes}<Typography className="h5-list-note" color="text.secondary" sx={{ py: 3, textAlign: 'center' }}>{needle && searching ? t('Loading…') : t('No matching sessions')}</Typography></>;
  // Every row with an engine tag (h5.js tags the rows whenever the order can be changed or more than one device is listed) starts with it: it opens and
  // closes the task, shows that it is open, and is the drag grip of a row that can be moved. Only an older server with this machine alone has no tags;
  // there the row keeps its chevron, so whether a task is open still shows.
  return [notes, ...shown.map(task => (
    <TaskRow
      key={task.ref} task={task} ui={ui} drag={drag} sessionDrag={sessionDrag} hot={hot && hot.task === task.ref ? hot.key : null} compact={compact}
      // The rename field of a session row: only the task it is under gets the menu.
      menu={rename && rename.rename.task === task.ref ? rename : null}
    />
  ))];
}

// The name of a task as the person typed it (no capitals forced on it), medium weight, one line with an ellipsis; the full name is its `title`.
// A computer has the compact list size (14px), a touch screen the MD2 list size (16px).
const TASK_TITLE_SX = theme => ({
  ...theme.typography.body2, fontWeight: 500, flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  [TOUCH]: { fontSize: theme.typography.body1.fontSize, lineHeight: 1.375 },
});
const sessionsText = count => `${count} ${t(count === 1 ? 'session' : 'sessions')}`;
// The dot at the end of a task row: orange when one of its sessions needs the person, else green when one runs (none when all are idle).
const taskState = task => (task.pending ? 'waiting' : task.running ? 'running' : null);
const becameWaiting = (now, before) => now === 'waiting' && before !== 'waiting';

// The task list of a computer (the owner's "4 Band" of prototype pr-ocy2nvb72j, 2026-12-23; "The compact layout" in docs/design/page-task-list.md): a
// task's line is a faint band across the list's whole width that sticks to the top while its sessions scroll under it, the sessions on the plain
// background. The line starts with a chevron (no tile) and ends with the device tag and the state square, whose place the "+" and the "⋯" take
// while the pointer is over the line or the focus is inside it. The selected line keeps the selected look over the band.
const BAND_GROUP_SX = { position: 'relative', '.h5-task + &': { mt: 0.5 } };
const BAND_SESSIONS_SX = { mx: 0.5, pb: 0, '& .h5-terminal-row': { scrollMarginTop: ONE_LINE_ROW.height }, '& .h5-backend-badge': { fontSize: 12 } };
const bandHeadSx = (selected, movable) => theme => ({
  position: 'sticky', top: 0, zIndex: 5, display: 'flex', alignItems: 'center', gap: 1, pl: 1.5, pr: 1.5, borderRadius: 0, bgcolor: COMPACT.band,
  boxShadow: `${selected ? `inset 3px 0 0 ${theme.palette.primary.main}, ` : ''}0 1px 2px rgba(0, 0, 0, 0.5)`,
  ...(selected ? { backgroundImage: `linear-gradient(${alpha(theme.palette.primary.main, 0.12)}, ${alpha(theme.palette.primary.main, 0.12)})` } : { '@media (hover: hover)': { '&:hover': { bgcolor: COMPACT.bandHover } } }),
  ...(movable ? HELD_ROW_SX : {}),
  // What the line ends with: the tag and the square, under the two buttons until the pointer or the focus comes (opacity, so nothing moves). The tag
  // that has the keyboard focus (the drag grip) stays, with the square.
  '& .h5-task-acts': { opacity: 0 }, // still on top and clickable: a mouse is over the line, so sees them, before it can press
  '&:hover, &:has(:focus-visible)': {
    '& .h5-task-acts': { opacity: 1 },
    '& .h5-task-tag, & .h5-task-slot': { opacity: 0, pointerEvents: 'none' },
  },
  '&:has(.h5-task-tag:focus-visible)': {
    '& .h5-task-acts': { opacity: 0, pointerEvents: 'none' },
    '& .h5-task-tag, & .h5-task-slot': { opacity: 1, pointerEvents: 'auto' },
  },
});

// One task row with its sessions. h5.js keeps the row object of a task that did not change (store.mjs `share`) and the drag props are stable
// (`useListDrag`), so a change of one task (a pushed activity state, a session opened) draws that row alone.
// On a computer the row's "+" (New session) and "⋯" appear while the pointer is over its line or the focus is inside it, in a space kept for them (where
// the status dot is shown otherwise); on a touch screen there is one "⋯" (44px), whose menu starts with New session (h5.js `taskMore`). Both "⋯" open a
// menu under the button, as a session row's does.
const TaskRow = React.memo(function TaskRow({ task, ui, drag, sessionDrag, menu, hot, compact }) {
  countRender('TaskRow');
  const state = taskState(task);
  // A task that starts to need the person: its dot pulses once ("The page's own motion" in docs/design/page-motion.md).
  const rowRef = useRef(null);
  usePulse(() => rowRef.current && rowRef.current.querySelector(':scope > .h5-task-head .h5-task-state'), state, becameWaiting);
  // The selected look goes to the shown session when it is listed under the row, else to the task itself.
  const selectedHere = task.selected && !(task.expanded && task.sessions && task.sessions.rows.some(row => row.current));
  const tag = task.device ? <TaskTag task={task} ui={ui} drag={drag} plain={compact} /> : null;
  const square = state && task.add ? (
    <StateSquare className="h5-task-state" data-state={state} look={sessionLook({ status: state })} aria-hidden="true"
      sx={compact ? {} : { position: 'absolute', right: 10, top: 'calc(50% - 6px)', transition: 'opacity 120ms ease-out', [TOUCH]: { position: 'relative', right: 'auto', top: 'auto', mr: 0.5 } }} />
  ) : null;
  // "+" (pointer input only) left of "⋯" (move, rename, working directory, archive, delete), which stays at the right end of the row
  const buttons = task.add ? (
    <>
      <IconButton className="h5-task-add h5-row-act" size="small" sx={{ p: 0.5, [TOUCH]: { display: 'none' } }} aria-label={t('New session')} title={t('New session') + NEW_SESSION_KEYS} aria-haspopup="dialog" onClick={() => ui.actions.addSession(task.ref)}><Icon name="add" size={18} /></IconButton>
      <IconButton className="h5-task-more h5-row-act" size="small" sx={{ p: 0.5 }} aria-label={t('Task actions')} title={t('Task actions')} aria-haspopup="menu" onClick={event => ui.actions.taskMore(task.ref, event.currentTarget)}><Icon name="taskMore" size={20} /></IconButton>
    </>
  ) : null;
  return (
    <Box
      ref={rowRef} className="h5-task" data-ref={task.ref} data-source={task.source} data-movable={task.movable ? 'true' : undefined}
      sx={compact ? BAND_GROUP_SX : { position: 'relative', ...(task.expanded ? { borderBottom: 1, borderColor: 'divider', '&:last-of-type': { borderBottom: 0 } } : {}) }}
    >
      {/* A row that can be moved is held on its line to drag it (the tag drags at once): no text selection or touch callout, but it still scrolls. */}
      <Box
        className={task.add ? 'h5-task-head h5-task-row' : 'h5-task-head'} data-selected={selectedHere ? 'true' : undefined} {...(task.movable ? drag.hold() : {})}
        sx={compact ? bandHeadSx(selectedHere, task.movable) : theme => ({
          display: 'flex', alignItems: 'center', gap: 1, pl: 1, pr: 0.5, borderRadius: 2, [TOUCH]: { pr: 0 },
          ...(selectedHere ? SELECTED_SX(theme) : HOVER_SX), ...REVEAL_SX, ...(task.movable ? HELD_ROW_SX : {}),
          '@media (hover: hover)': { '&:hover .h5-task-state': { opacity: 0 } }, '&:has(:focus-visible) .h5-task-state': { opacity: 0 },
        })}
      >
        {compact ? null : tag}
        <ListItemButton
          component="button" className="h5-task-item" aria-current={task.selected ? 'true' : undefined} aria-expanded={task.stale ? undefined : task.expanded}
          disabled={Boolean(task.stale)} data-offline={task.offline ? 'true' : undefined}
          onClick={() => ui.actions.toggleTask(task.ref)}
          sx={{ flex: '1 1 auto', minWidth: 0, minHeight: ONE_LINE_ROW.height, py: 0, px: 0.5, borderRadius: 2, textAlign: 'left', '&:hover': { bgcolor: 'transparent' }, '&.Mui-disabled': { opacity: 1 }, ...(task.offline ? { color: 'text.disabled' } : {}), [TOUCH]: { minHeight: ONE_LINE_ROW.touchHeight } }}
        >
          <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 1, width: '100%', minWidth: 0 }}>
            {task.device && !compact ? null : <Box component="span" className="h5-task-chevron" aria-hidden="true" sx={{ display: 'inline-flex', flex: '0 0 auto', color: 'text.secondary', transform: task.expanded ? 'rotate(90deg)' : 'none' }}><Icon name="treeChevron" size={14} /></Box>}
            <Box component="span" className="h5-task-title" translate="no" title={task.title} sx={TASK_TITLE_SX}>{task.title}</Box>
            {/* The number of sessions, quiet: the words are its tooltip and what a screen reader hears. */}
            {task.count != null ? (
              <>
                <Box component="span" className="h5-task-count" aria-hidden="true" title={sessionsText(task.count)} sx={{ ...ON_ROW_CAPTION, flex: '0 0 auto', typography: 'caption', color: 'text.secondary' }}>{task.count}</Box>
                <Box component="span" sx={VISUALLY_HIDDEN}>{`, ${sessionsText(task.count)}`}</Box>
              </>
            ) : null}
            {task.offline && task.count == null ? <Box component="span" className="h5-task-offline" sx={{ ...ON_ROW_CAPTION, flex: '0 0 auto', typography: 'caption', color: 'text.disabled' }}>{t('offline')}</Box> : null}
          </Box>
        </ListItemButton>
        {compact ? (
          // The tag (also the drag grip) and the square, with the two buttons over them.
          <Box className="h5-task-trail" sx={{ flex: '0 0 auto', alignSelf: 'stretch', position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 1, minWidth: 56, '& .h5-device-tag': { fontSize: 12 } }}>
            {tag}
            <Box component="span" className="h5-task-slot" sx={{ flex: '0 0 auto', display: 'flex', width: 12, height: 12 }}>{square}</Box>
            {buttons ? <Box className="h5-task-actions h5-task-acts" sx={{ position: 'absolute', zIndex: 2, right: -4, top: 0, bottom: 0, display: 'flex', alignItems: 'center', gap: 0.25 }}>{buttons}</Box> : null}
          </Box>
        ) : task.add ? (
          <Box className="h5-task-actions" sx={{ flex: '0 0 auto', position: 'relative', display: 'flex', alignItems: 'center', gap: 0.25 }}>
            {square}
            {buttons}
          </Box>
        ) : null}
      </Box>
      {task.expanded && task.sessions ? <Sessions ui={ui} taskId={task.ref} sessions={task.sessions} menu={menu} drag={sessionDrag} hot={hot} compact={compact} /> : null}
    </Box>
  );
});

// The folder name the server makes from a task title (titleToSlug in routes/tasks.js and services/engine-tasks.js), for the default path shown.
const slug = title => title.replace(/\s+/g, '-').replace(/[^a-zA-Z0-9\u4e00-\u9fff\-_.]/g, '').replace(/^-+|-+$/g, '') || 'task';

// The New task dialog, opened by "New task" at the end of the task list (h5.js `openNewTask`; `newTaskOpen` in the store). Every opening starts empty, on
// the machine a task was last made on (`h5-create-on`, the shared page state: the same on every device and engine), else the first device in the one
// order of devices; never "the engine of this page" ("Create on" in docs/design/entry-symmetry.md). Create makes the task (h5.js `createTask`); the dialog
// closes once it is made and the new task is opened. While it is being made nothing can be pressed and the dialog does not close; a failure is a notice
// and an inline Alert, and with a working directory the field says so instead.
const CREATE_ON_KEY = 'h5-create-on';
export function NewTaskDialog({ state, ui }) {
  const open = Boolean(state.newTaskOpen);
  const phone = useMediaQuery(theme => theme.breakpoints.down('sm'));
  const [title, setTitle] = useState('');
  const [workDir, setWorkDir] = useState('');
  const [dirError, setDirError] = useState('');
  const [failed, setFailed] = useState(false); // the task was not created (no working directory to blame)
  const [base, setBase] = useState(null); // the folder new tasks of this machine go under (the user's setting, TASKS_BASE_DIR, else ~/tasks)
  const [on, setOn] = useState(null); // "Create on": the service chosen in this dialog; null: the one chosen last time
  const last = useShared(CREATE_ON_KEY);
  const lastStart = useShared(START_KEY); // "Start with": the kind chosen last, shared like "Create on"
  const [startOn, setStartOn] = useState(null); // the kind chosen in this dialog; null: the one chosen last time
  const [infoSeen, setInfoSeen] = useState(0); // counts the answers of an engine's info (its capabilities decide which kinds it offers)
  useFocusedInView(open);
  useEffect(() => { if (open) { setTitle(''); setWorkDir(''); setDirError(''); setFailed(false); setOn(null); setStartOn(null); } }, [open]);
  // The services a task can be made on: online and in the list, in the one order of devices (h5.js). A choice that went offline or was hidden meanwhile
  // falls back to the first that is left.
  const targets = state.sources.filter(source => !source.offline && !source.hidden);
  const remembered = on === null ? targets.find(source => source.key === last) : null;
  const picked = targets.find(source => source.key === on) || remembered || targets[0];
  const onKey = picked ? picked.key : 'local';
  const target = ui.actions.newTaskTarget ? ui.actions.newTaskTarget(onKey) : { local: true };
  // The kinds this engine offers (one that cannot run a kind does not offer it); an engine that has not said yet is asked once.
  useEffect(() => {
    if (!open || !ui.actions.loadTargetInfo) return;
    let live = true;
    ui.actions.loadTargetInfo(onKey).then(() => { if (live) setInfoSeen(count => count + 1); }).catch(() => {});
    return () => { live = false; };
  }, [open, onKey]);
  const offered = offeredStarts(agent => (target.runsAgent ? target.runsAgent(agent) : true), Boolean(target.chats));
  const chosenStart = resolveStart(startOn === null ? lastStart : startOn, offered);
  useEffect(() => {
    if (!open || !target.local) return;
    let live = true;
    api('GET', '/auth/me').then(user => { if (live) setBase((user && user.effective_work_dir) || null); }).catch(() => {});
    return () => { live = false; };
  }, [open, target.local]);
  // An empty field keeps the default rule: the path shown is only a hint and is never sent.
  const defaultPath = target.local && base ? `${base.replace(/\/+$/, '')}/${slug(title.trim() || 'task')}` : '';
  const submit = async event => {
    event.preventDefault();
    const value = title.trim();
    const dir = workDir.trim();
    if (!value || state.creatingTask) return;
    if (dir && ui.actions.isAbsolutePath && !ui.actions.isAbsolutePath(dir)) { setDirError('Enter an absolute path'); return; }
    setDirError('');
    setFailed(false);
    if (await ui.actions.createTask(value, dir, onKey, chosenStart)) { writeShared(START_KEY, startToStore(chosenStart)); if (state.sources.length > 1) writeShared(CREATE_ON_KEY, onKey); } // the start of the next "Create on", here and on every other device
    else if (dir) setDirError('The task was not created. Check the working directory.'); else setFailed(true);
  };
  const busy = state.creatingTask;
  const close = () => ui.actions.closeNewTask();
  return (
    <Dialog id="h5-new-task-dialog" open={open} onClose={close} fullWidth maxWidth="sm" {...screenDialog(phone)} aria-labelledby="h5-new-task-title-label" sx={CREATE_DIALOG_SX}>
      <Box component="form" id="h5-new-task" className="h5-new-task" autoComplete="off" onSubmit={submit} sx={DIALOG_FORM_SX}>
        <DialogTitle id="h5-new-task-title-label" sx={phone ? { pt: 'max(16px, env(safe-area-inset-top))' } : null}>{t('New task')}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <TextField
            id="h5-new-task-title" autoFocus size="small" fullWidth placeholder={t('New task title')} value={title} onChange={event => setTitle(event.target.value)} sx={{ mt: 1 }}
            slotProps={{ htmlInput: { maxLength: 200, enterKeyHint: 'done', 'aria-label': t('New task title') } }} // no floating label: its id would be the dialog title's
          />
          {/* "Create on" comes after the title (the first field, with the focus): it decides the default working directory shown below it. */}
          {state.sources.length > 1 ? (
            <TextField
              id="h5-new-task-on" className="h5-new-task-on-row" select size="small" fullWidth label={t('Create on')} value={onKey} onChange={event => setOn(event.target.value)}
              helperText={remembered ? <span id="h5-new-task-on-help">{t('The machine you chose last time')}</span> : null}
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { 'aria-label': t('Create on') } }}
            >
              {targets.map(source => <option key={source.key} value={source.key} translate="no">{deviceText(source)}</option>)}
            </TextField>
          ) : null}
          <TextField
            id="h5-new-task-dir" size="small" fullWidth label={t('Working directory')} value={workDir} placeholder={defaultPath || t('Default folder')}
            onChange={event => { setWorkDir(event.target.value); setDirError(''); }} error={Boolean(dirError)}
            sx={{ '& .MuiInputLabel-root': { pointerEvents: 'none' } }} // a tap on the label over the outline reaches the field (a whole 44px target on a narrow phone)
            helperText={<span id="h5-new-task-dir-help">{dirError ? t(dirError) : target.local
              ? `${t('Leave empty to use the default:')} ${defaultPath || t('a folder named after the task under the tasks folder')}`
              : t('Absolute path on the remote engine. Leave empty to use a folder named after the task under that engine’s tasks folder.')}</span>}
            slotProps={{ inputLabel: { shrink: true }, htmlInput: { autoCapitalize: 'off', spellCheck: false, 'aria-label': t('Working directory') } }}
          />
          <TextField
            id="h5-new-task-start" select size="small" fullWidth label={t('Start with')} value={chosenStart} onChange={event => setStartOn(event.target.value)}
            helperText={<span id="h5-new-task-start-help">{t('Remembered for next time')}</span>} data-seen={infoSeen}
            slotProps={{ inputLabel: { shrink: true }, htmlInput: { 'aria-label': t('Start with') } }}
          >
            {offered.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
          </TextField>
          {failed ? <DialogError id="h5-new-task-error" sx={{ mt: 0 }}>{t('The task was not created.')}</DialogError> : null}
        </DialogContent>
        <DialogActions sx={phone ? { pb: 'max(8px, env(safe-area-inset-bottom))' } : null}>
          <Button id="h5-new-task-cancel" onClick={close} disabled={busy}>{t('Cancel')}</Button>
          <Button id="h5-new-task-create" type="submit" variant="contained" disabled={busy}>{t('Create')}</Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

// The list reads the tasks, the Archived section and, while a session row is being renamed, the menu (only then: another menu draws no row).
const PANEL = state => ({ taskList: state.taskList, archived: state.archived, searching: state.searchBusy, rename: state.menu && state.menu.rename ? state.menu : null, restartPending: state.restartPending });
// The two views of the list ("Recent tab" in docs/design/page-task-list.md): By task (the tasks with their sessions) and Recent (the sessions used on
// this device, most recent first; RecentList.jsx). The choice is remembered on this device.
const TAB_KEY = 'h5-task-list-tab'; // the person's choice, the same on every device and engine (the shared page state, shared-store.mjs)
// MD2 fixed tabs: two equal tabs over the full width, the chosen one in primary with a 2px indicator, the other in medium emphasis. Drawn on MUI's
// ButtonBase (its ripple and focus ring) in a tablist of our own: MUI `Tabs` with `Tab` would add about 20 KB to the first screen (its scrolling code),
// over the budget of test/page-bundles.test.js. The arrow keys, Home and End move to the other tab and choose it; only the chosen tab is a Tab stop.
const TAB_SX = on => theme => ({
  flex: '1 1 0', minWidth: 0, minHeight: 40, px: 2, ...theme.typography.subtitle2, color: on ? 'primary.main' : 'text.secondary',
  boxShadow: on ? `inset 0 -2px 0 ${theme.palette.primary.main}` : 'none', '@media (hover: hover)': { '&:hover': { bgcolor: 'action.hover' } },
  '&.Mui-focusVisible': { bgcolor: 'action.focus' }, [TOUCH]: { minHeight: 48 },
});
const TABS = [['tasks', 'By task', 'h5-task-list'], ['recent', 'Recent', 'h5-recent-list']];
function ListTabs({ tab, choose }) {
  const key = event => {
    const next = { ArrowLeft: -1, ArrowRight: 1, Home: -9, End: 9 }[event.key];
    if (!next) return;
    event.preventDefault();
    const at = Math.max(0, Math.min(TABS.length - 1, TABS.findIndex(([value]) => value === tab) + next));
    choose(TABS[at][0]);
    document.getElementById(`h5-tab-${TABS[at][0]}`)?.focus();
  };
  return (
    <Box id="h5-task-tabs" role="tablist" aria-label={t('Task list view')} onKeyDown={key} sx={{ display: 'flex', flex: '0 0 auto', mb: 1, boxShadow: theme => `inset 0 -1px 0 ${theme.palette.divider}` }}>
      {TABS.map(([value, label, panel]) => (
        <ButtonBase
          key={value} id={`h5-tab-${value}`} role="tab" aria-selected={tab === value} tabIndex={tab === value ? 0 : -1} aria-controls={tab === value ? panel : undefined}
          onClick={() => choose(value)} sx={TAB_SX(tab === value)}
        >{t(label)}</ButtonBase>
      ))}
    </Box>
  );
}
function Panel({ ui, wide }) {
  const state = useStore(ui, PANEL, shallowEqual);
  countRender('TaskPanel');
  const [query, setQuery] = useState('');
  // A phone under 360px: the list beside the drawer's rail is 215px and "Search sessions" is cut in the field; the short word fits (the field keeps its full name).
  const tiny = useMediaQuery('(max-width: 359.98px)', { noSsr: true });
  const tab = useShared(TAB_KEY) === 'recent' ? 'recent' : 'tasks';
  const compact = useStore(ui, isCompact);
  const skew = useStore(ui, SKEW); // an engine runs an older version (Update.jsx): the banner below the title
  const recent = tab === 'recent';
  // The text typed in the search (the action is optional: a page that does not load h5.js has no session search): h5.js reads the sessions of every task for it (also of the closed ones) once the typing paused, and lets them go when the search ends.
  const needle = recent ? '' : query.trim();
  useEffect(() => {
    const timer = setTimeout(() => ui.actions.searchTasks?.(needle), needle ? 250 : 0);
    return () => clearTimeout(timer);
  }, [needle, ui]);
  useEffect(() => () => ui.actions.searchTasks?.(''), [ui]);
  const chooseTab = value => writeShared(TAB_KEY, value === 'recent' ? value : null);
  const [options, setOptions] = useState(null); // the "List options" button while its menu is open
  const listRef = useRef(null);
  const floatRef = useRef(null);
  const liveRef = useRef(null);
  const searchRef = useRef(null);
  const drag = useListDrag(listRef, floatRef, liveRef, ui, TASK_DRAG);
  const sessionDrag = useListDrag(listRef, floatRef, liveRef, ui, SESSION_DRAG);
  // Rows that come, go and open ("List motion" in docs/design/page-motion.md); after the drags, so a drop's own slide runs first and is left alone. A
  // search typed or the tab chosen changes the list at once.
  useListMotion(listRef, { rows: LIST_ROWS, key: listRowKey, quiet: `${needle}\n${recent}` });
  const tasks = state.taskList && state.taskList.tasks;
  // The keyboard of the search ("Quick switcher" in docs/design/page-task-list.md): the matching session rows in the order drawn, one highlighted.
  const [hotKey, setHotKey] = useState(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const hits = needle ? searchHits(tasks, needle.toLowerCase()) : [];
  const hotAt = hotIndex(hits, hotKey);
  const hot = hotAt >= 0 ? { task: hits[hotAt].task, key: hits[hotAt].key } : null;
  useEffect(() => { setHotKey(null); }, [needle]);
  useEffect(() => {
    const row = hot && listRef.current ? [...listRef.current.querySelectorAll('.h5-terminal-row[data-hot="true"]')][0] : null;
    if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
  }, [hot && hot.key]);
  const searchKey = event => {
    if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); setQuery(''); return; }
    if (recent || !needle) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setHotKey(moveHot(hits, hot && hot.key, event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key === 'Enter' && hot && !event.nativeEvent.isComposing) {
      event.preventDefault();
      const hit = hits[hotAt];
      setQuery('');
      ui.actions.openRow(hit.task, hit.row);
    }
  };
  const option = run => () => { setOptions(null); run(); };
  return (
    <Box className="h5-task-panel" sx={theme => ({ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minWidth: 0, height: '100%', minHeight: 0, ...DRAG_SX(theme) })}>
      {/* The top of the list: the title with New task at its right, the tabs, then the search field with the list options at its end. */}
      <Box className="h5-sheet-header" data-window-drag sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minHeight: 48, pl: 2, pr: 1, [TOUCH]: { minHeight: 56 } }}>
        <Typography id="h5-tasks-title" variant="h6" component="h2" sx={{ flex: '1 1 auto', minWidth: 0 }}>{t('Tasks')}</Typography>
        {/* A phone's list beside the rail is 271px wide (215px on a 320px phone, where the button is its icon alone). */}
        <Button id="h5-add-task" color="primary" size="medium" startIcon={<Icon name="add" size={wide ? 18 : 20} />} aria-haspopup="dialog" aria-label={t('New task')} title={t('New task')} onClick={() => ui.actions.openNewTask()}
          sx={[{ flex: '0 0 auto', px: 1.25 }, !wide && PHONE_NEW_TASK]}><span className="h5-new-task-label">{t('New task')}</span></Button>
        {wide ? null : <IconButton id="h5-close-tasks" aria-label={t('Close')} title={t('Close')} onClick={() => ui.actions.closeTasks()}><Icon name="close" size={20} /></IconButton>}
      </Box>
      {skew ? <VersionSkewBanner ui={ui} skew={skew} /> : null}
      <ListTabs tab={recent ? 'recent' : 'tasks'} choose={chooseTab} />
      <Box className="h5-task-search" sx={{ px: 1.5, pt: 0.5, pb: 1 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <TextField
            size="small" fullWidth type="search" placeholder={t(tiny && !wide ? 'Search' : 'Search sessions')} value={query} onChange={event => setQuery(event.target.value)}
            onKeyDown={searchKey} onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)}
            slotProps={{
              input: {
                inputRef: searchRef,
                startAdornment: <InputAdornment position="start" sx={{ color: 'text.secondary', mr: 0.5 }}><Icon name="search" size={16} /></InputAdornment>,
                endAdornment: query ? (
                  <InputAdornment position="end">
                    <IconButton id="h5-task-search-clear" size="small" edge="end" aria-label={t('Clear search')} title={t('Clear search')} onClick={() => { setQuery(''); if (searchRef.current) searchRef.current.focus(); }} sx={{ p: 0.5 }}><Icon name="close" size={14} /></IconButton>
                  </InputAdornment>
                ) : null,
                sx: {
                  typography: 'body2', bgcolor: 'action.hover', '& input': { py: 1 }, '& input::-webkit-search-cancel-button': { display: 'none' },
                  '&:not(.Mui-focused):not(:hover) .MuiOutlinedInput-notchedOutline': { borderColor: 'transparent' },
                  ...(compact ? { height: COMPACT.field, '& input': { py: 0, height: '100%', boxSizing: 'border-box' } } : {}),
                },
              },
              htmlInput: { id: 'h5-task-search-input', 'aria-label': t('Search sessions') },
            }}
          />
          {/* The less used list actions (open or close every task's sessions) wait behind one button at the end of the search field. */}
          <IconButton
            id="h5-task-list-more" size="small" aria-label={t('List options')} title={t('List options')} aria-haspopup="menu" aria-expanded={options ? 'true' : undefined}
            aria-controls={options ? 'h5-task-list-menu' : undefined} onClick={event => setOptions(event.currentTarget)} sx={{ p: 0.5 }}
          ><Icon name="taskMore" size={20} /></IconButton>
          <Menu
            id="h5-task-list-menu" anchorEl={options} open={Boolean(options)} onClose={() => setOptions(null)}
            anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}
          >
            {/* Opening and closing the tasks' session lists has nothing to do on the Recent tab. */}
            <MenuItem id="h5-expand-all" disabled={recent} onClick={option(() => ui.actions.expandAll())} sx={{ typography: 'body2', [TOUCH]: { minHeight: 36 } }}>{t('Expand all')}</MenuItem>
            <MenuItem id="h5-collapse-all" disabled={recent} onClick={option(() => ui.actions.collapseAll())} sx={{ typography: 'body2', [TOUCH]: { minHeight: 36 } }}>{t('Collapse all')}</MenuItem>
            {/* While the last restart left sessions that are not settled ("The list and the reminder" in docs/design/terminals.md). */}
            {/* A computer has no caption line over the Recent list: "Clear list" is here (h5.js `clearRecent`; a capsule offers Undo). */}
            {compact && recent ? <MenuItem id="h5-recent-clear" disabled={!switcherCards(ui.get().recent, ui.get().shownTarget).some(card => !card.current)} onClick={option(() => ui.actions.clearRecent())} sx={{ typography: 'body2', [TOUCH]: { minHeight: 36 } }}>{t('Clear list')}</MenuItem> : null}
            {state.restartPending ? <MenuItem id="h5-restart-menu" onClick={option(() => ui.actions.openRestartList())} sx={{ typography: 'body2', [TOUCH]: { minHeight: 36 } }}>{t('Interrupted by the restart')}</MenuItem> : null}
          </Menu>
        </Box>
        {!recent && showCaption({ wide, focused: searchFocused, text: query }) ? (
          <Typography id="h5-task-search-keys" variant="caption" component="p" color="text.secondary" sx={{ mt: 0.5, px: 0.5 }}>{t(SEARCH_CAPTION)}</Typography>
        ) : null}
      </Box>
      {/* Basis 0: a long list (many open tasks) scrolls inside its own space instead of squeezing the rows below it (the settings row). Dragging, the
          rename field kept in view and the Archived section belong to the By task tab; the Recent tab is its own list. */}
      {recent ? (
        <Box id="h5-recent-list" role="tabpanel" aria-labelledby="h5-tab-recent" className="h5-recent-list" sx={{ flex: '1 1 0', minHeight: 0, overflowY: 'auto', px: 1, pb: 0.5, ...(compact ? { '& .h5-backend-badge, & .h5-device-tag': { fontSize: 12 } } : {}) }}>
          <RecentScreen ui={ui} query={query} rename={state.rename} />
        </Box>
      ) : (
        <List id="h5-task-list" ref={listRef} className="h5-task-list" role="tabpanel" aria-labelledby="h5-tab-tasks" disablePadding sx={{ flex: '1 1 0', minHeight: 0, overflowY: 'auto', px: compact ? 0 : 0.5, pb: 0.5, ...(compact ? { '& > #h5-archived': { mx: 0.5 } } : {}) }}>
          <Tasks taskList={state.taskList} rename={state.rename} searching={state.searching} ui={ui} query={query} drag={drag} sessionDrag={sessionDrag} hot={hot} compact={compact} />
          {/* Archived tasks are not searched: the entry goes away while a search is on. */}
          {query.trim() ? null : <ArchivedTasks archived={state.archived} ui={ui} />}
        </List>
      )}
      {/* The floating copy of a dragged row goes in here (useListDrag), and a keyboard move or a session moved is announced in the live region. */}
      <Box ref={floatRef} className="h5-task-float-host" />
      <Box id="h5-task-order-live" ref={liveRef} aria-live="assertive" aria-atomic="true" sx={VISUALLY_HIDDEN} />
    </Box>
  );
}

// The New task button of a phone's title row: 44px high; where the list is 215px wide (a phone under 360px) its icon alone, 44 x 44px, named by its label.
const PHONE_NEW_TASK = { minHeight: 44, '@media (max-width: 359.98px)': { minWidth: 44, px: 0, '& .MuiButton-startIcon': { m: 0 }, '& .h5-new-task-label': { display: 'none' } } };

const SKEW = state => state.versionSkew || null;

// The drawer container. A phone: an MD2 modal navigation drawer from the left (min(320px, 100vw - 56px) wide, over a 32% scrim; the page under it
// stays where it is), the navigation rail at its left (NavRail.jsx `drawer`) and the task list beside it; it lies over every destination's page. A wide screen (a computer, a landscape tablet): a permanent sidebar of 304px right of the navigation rail.
const DRAWER_KEYS = ['wide', 'sidebarCollapsed', 'tasksOpen'];
const SURFACE = `linear-gradient(${alpha('#fff', Number(getOverlayAlpha(1)))}, ${alpha('#fff', Number(getOverlayAlpha(1)))})`; // MD2 dark surface at 1dp, as the rail and the header
export function TaskDrawer({ ui }) {
  const state = useStoreKeys(ui, DRAWER_KEYS);
  // The height follows the visual viewport (--h5-height, h5.js `fitViewport`), so the on-screen keyboard shortens the list instead of covering its end
  // (a name field in the list stays visible above the keyboard). The widths are the CSS variables of h5.css (--h5-sidebar-width, --h5-drawer-width).
  const height = 'var(--h5-height, 100%)';
  if (state.wide) {
    // Folded away with the header button (entry.jsx `toggleSidebar`): what is shown then fills the whole width.
    if (state.sidebarCollapsed) return null;
    const paper = { className: 'h5-sheet-panel', id: 'h5-tasks', sx: { width: 'var(--h5-sidebar-width)', maxWidth: '100%', height, backgroundImage: 'none', left: 'var(--h5-nav-width, 0px)' } };
    return (
      // The permanent drawer's own element has no size (its paper is fixed), so the sidebar is the paper.
      <Drawer variant="permanent" slotProps={{ paper }} sx={{ '& .MuiDrawer-paper': { position: 'fixed' } }}>
        <Panel ui={ui} wide={state.wide} />
      </Drawer>
    );
  }
  // touch-action and overscroll: the finger's sideways drag belongs to the drawer (DrawerGestures.jsx), not to the browser's own pan or history swipe.
  const paper = { className: 'h5-sheet-panel', sx: { width: 'var(--h5-drawer-width)', maxWidth: '100%', height, bgcolor: 'background.paper', backgroundImage: SURFACE, borderRadius: 0, flexDirection: 'row', touchAction: 'pan-y', overscrollBehaviorX: 'contain' } };
  return (
    <Drawer
      id="h5-tasks" open={state.tasksOpen} onClose={() => ui.actions.closeTasks()}
      slotProps={{ paper, backdrop: { id: 'h5-task-backdrop', sx: { bgcolor: 'rgba(0, 0, 0, 0.32)' } } }}
      ModalProps={{ 'aria-labelledby': 'h5-tasks-title' }}
      sx={{ zIndex: theme => theme.zIndex.modal }} // over a destination's full-screen dialog too (the apps', Mail)
    >
      <NavRail ui={ui} drawer />
      <Panel ui={ui} wide={state.wide} />
    </Drawer>
  );
}
