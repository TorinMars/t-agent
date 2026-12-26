// The floating window "Keys and tools" over the session page, and the small group of keys that comes by itself while Claude asks ("The floating window: keys
// and tools" in docs/design/page-terminal-mouse-ball.md). The fan's button "Keys and tools" shows and hides the window (float-keys-state.mjs, per device), as does `ui.actions.toggleKeysTools`;
// FloatKeysGate.jsx decides when it is drawn; it lives in the mouse handle's chunk (screen-mouse-ball.jsx).
//   The window: a top row with the grip (drag it anywhere inside the session area), the name and Hide; the KEYS; under a hairline the TOOLS. Over a terminal
//   the keys are Esc, Tab, the arrows as on a keyboard, Backspace, Ctrl, Enter and "More keys", which opens the rest of the key row's keys under them. TOOLS:
//   the function buttons of the bottom tools row (the other view of a Claude session, the two keyboards, upload, saved commands, voice, docs), each running
//   what the row's button runs. Nothing is a second implementation: the keys, their look and their press rules are key-pad.jsx (`ui.actions.key`, the one-shot
//   latches, the repeat of a held arrow or Backspace, the tick), and every tool is the page action of its button.
//   In a chat there is no terminal to send a key to, so the four keys Esc, Up, Down and Enter do what they mean there (`chatKey`): Esc stops Claude, the
//   arrows move through the buttons of the card that asks (no card: they scroll the conversation by half its height), Enter chooses the button the arrows
//   reached, else sends the composer's text as typed.
//   The group while Claude asks (touch input mode, the window hidden): Up, Down, Enter and Esc at the bottom right, gone when the question is answered. It
//   never changes whether the window is shown.
// Both stand inside the free area (float-keys-model.mjs `freeArea`: under the header, above the prompt row and the footer rows of the terminal, above the
// on-screen keyboard) and follow it: the place is worked out again when the window, the visual viewport or the terminal box changes size, never by a timer.
// A press keeps the focus where it is (the mouse down is stopped), so the window stays while the person types.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { alpha } from '@mui/material/styles';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import ToggleButton from '@mui/material/ToggleButton';
import { named, t } from './common.jsx';
import { Icon } from './Icons.jsx';
import { KEY, KeyButtons, ALL_KEYS, keyById, keyId, tickKey, useKeyPress } from './key-pad.jsx';
import { DURATION, EASING, play } from './motion.mjs';
import { intersect } from './mouse-ball-model.mjs';
import { shallowEqual } from './store.mjs';
import { TOUCH } from './theme.mjs';
import { useStore } from './use-store.mjs';
import { rowOverTerminal } from './input-block.mjs';
import { subscribeRange } from './input-block-state.mjs';
import { CHAT_KEYS, FLOAT, MAIN_KEYS, areaBesideRow, askCentre, askKeys, askSize, fitHeight, floatPlaceFor, floatTools, freeArea, moreKeys, toolsEnv, windowCentre, windowSize } from './float-keys-model.mjs';
import { floatPlace, setFloatPlace, setFloatShown } from './float-keys-state.mjs';

const NAME = 'Keys and tools';
const T = FLOAT.TOUCH;
const D = FLOAT.DENSE;
const DRAG_SLOP = 4; // a press on the top row that moves less is not a drag
const SWITCH_TO = { chat: 'Switch to chat', terminal: 'Switch to terminal' }; // the names of the view button (ViewSwitch.jsx)

// What the window draws of the page's state.
const PICK = state => ({
  input: state.input, touch: state.input !== 'pointer', chat: Boolean(state.chat), agent: state.terminalAgent, mods: state.mods, viewSwitch: state.viewSwitch, viewBusy: Boolean(state.viewBusy),
  cell: state.terminalCell, promptRow: state.terminalPromptRow, osk: Boolean(state.osk), keyboard: state.keyboard, designOpen: Boolean(state.design && state.design.open),
});

const rectOf = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
function viewportRect() {
  const vv = window.visualViewport;
  return vv ? { left: vv.offsetLeft, top: vv.offsetTop, right: vv.offsetLeft + vv.width, bottom: vv.offsetTop + vv.height } : { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
}
// The visible session area: the terminal box (a chat is drawn in it too) within the visual viewport, as the mouse handle reads it (MouseBall.jsx `geometry`).
// The bottom bar can stand over the box's lower part (a chat's composer, a draft that grew upward) and a chat has its status row above it: the area ends
// where the first of them begins. The input row over the prompt (`rowOverTerminal`) stands inside the terminal instead: `row` is then its box.
function sessionArea() {
  const box = document.getElementById('h5-terminal');
  const area = box ? intersect(rectOf(box), viewportRect()) : null;
  if (!area) return null;
  const bar = document.getElementById('h5-bottom');
  if (bar && rowOverTerminal(bar.dataset.block) && bar.getClientRects().length) return { ...area, row: bar.dataset.block === 'none' ? null : rectOf(bar) };
  let bottom = area.bottom;
  for (const el of [bar, document.querySelector('.h5-chat-statusrow')]) {
    const top = el && el.getClientRects().length ? el.getBoundingClientRect().top : Infinity;
    if (top > area.top && top < bottom) bottom = top;
  }
  return { ...area, bottom };
}

// The surface of both: the dark theme's paper with its elevation overlay, a hairline, the theme's 8px corners; placed with `translate` from the top left.
const SURFACE = {
  position: 'fixed', left: 0, top: 0, zIndex: 1, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', overflow: 'hidden', border: 1, borderColor: 'divider', borderRadius: 2,
  userSelect: 'none', WebkitUserSelect: 'none', touchAction: 'manipulation', visibility: 'hidden', '&[data-placed]': { visibility: 'visible' },
};
const HEAD = {
  flex: '0 0 auto', display: 'flex', alignItems: 'center', boxSizing: 'content-box', height: D.head, pr: 0.5, borderBottom: 1, borderColor: 'divider', cursor: 'grab', touchAction: 'none',
  '&[data-drag]': { cursor: 'grabbing' }, [TOUCH]: { height: T.head },
};
const GRIP = { flex: '0 0 auto', display: 'flex', alignItems: 'center', justifyContent: 'center', width: 24, height: '100%', color: 'text.secondary', [TOUCH]: { width: 32 } };
const TITLE = { flex: '1 1 auto', minWidth: 0, pl: 0.5, typography: 'body2', fontWeight: 500, color: 'text.primary', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const HIDE = {
  flex: '0 0 auto', minWidth: 44, height: 28, px: 1, py: 0, typography: 'body2', fontWeight: 500, '& .MuiButton-endIcon': { ml: 0.5, mr: 0 },
  [TOUCH]: { height: 44, minHeight: 44 },
};
const BODY = { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', scrollbarWidth: 'none', '&::-webkit-scrollbar': { display: 'none' } };
const BLOCK = { p: `${FLOAT.PAD}px`, '& + &': { borderTop: 1, borderColor: 'divider' } };
const GRID = { display: 'grid', gridTemplateColumns: `repeat(${FLOAT.COLS}, ${D.cell}px)`, gridAutoRows: `${D.row}px`, [TOUCH]: { gridTemplateColumns: `repeat(${FLOAT.COLS}, ${T.cell}px)`, gridAutoRows: `${T.row}px` } };
// A key of the window: the key row's key (key-pad.jsx `KEY`) in one cell of the grid.
const CELL_KEY = {
  ...KEY, minWidth: 0, width: D.cell, height: D.row, px: 0, '&::before': { ...KEY['&::before'], inset: '2px' }, '& .MuiTouchRipple-root': { inset: '2px', borderRadius: 2 },
  [TOUCH]: { width: T.cell, height: T.row, '&::before': { inset: '4px 2px' }, '& .MuiTouchRipple-root': { inset: '4px 2px' } },
};
const SELECTED_TOOL = theme => ({ color: theme.palette.primary.main, backgroundColor: alpha(theme.palette.primary.main, theme.palette.action.selectedOpacity) });
const TOOL = {
  width: D.cell, height: D.row, p: 0, borderRadius: 2, color: 'text.primary', '& .MuiTouchRipple-root': { borderRadius: 2 },
  '&[aria-pressed="true"], &[aria-expanded="true"]': SELECTED_TOOL, [TOUCH]: { width: T.cell, height: T.row },
};

const inPage = node => { const app = document.getElementById('h5-app'); return app ? createPortal(node, app) : node; };

// Places `node` (a box of `size`) with its centre from `centreOf(free)`, inside the free area, now and whenever the area changes. `deps`: what else moves it.
// Returns `again()` (place it now) and the last geometry (`at.current`: { free, centre, size }).
function usePlacing(node, size, centreOf, { chat, cell, promptRow }, deps) {
  const at = useRef(null);
  const run = useRef(() => {});
  run.current = () => {
    const el = node.current;
    const area = el ? sessionArea() : null;
    if (!area) { if (el) el.removeAttribute('data-placed'); return; }
    const free = area.row ? freeArea(areaBesideRow(area, area.row, { cell, height: size.height }), { chat: true }) : freeArea(area, { chat, cell, promptRow });
    const box = { width: size.width, height: fitHeight(free, size) };
    const centre = centreOf(free, box);
    at.current = { free, centre, size: box };
    el.style.width = `${box.width}px`;
    el.style.height = `${box.height}px`;
    el.style.translate = `${Math.round(centre.x - box.width / 2)}px ${Math.round(centre.y - box.height / 2)}px`;
    el.setAttribute('data-placed', '');
  };
  useLayoutEffect(() => { run.current(); });
  useEffect(() => {
    const again = () => run.current();
    const vv = window.visualViewport;
    window.addEventListener('resize', again);
    const stopRow = subscribeRange(again); // the input row over the prompt moved or grew
    if (vv) { vv.addEventListener('resize', again); vv.addEventListener('scroll', again); }
    const box = document.getElementById('h5-terminal');
    const bar = document.getElementById('h5-bottom');
    const observer = box && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(again) : null;
    const status = document.querySelector('.h5-chat-statusrow');
    if (observer) { observer.observe(box); if (bar) observer.observe(bar); if (status) observer.observe(status); }
    return () => {
      stopRow();
      window.removeEventListener('resize', again);
      if (vv) { vv.removeEventListener('resize', again); vv.removeEventListener('scroll', again); }
      if (observer) observer.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { at, again: () => run.current() };
}
// It comes with one short fade and a small growth (motion.mjs `play`: with reduced motion only the fade); it goes at once.
function useArrive(node, kind) {
  useLayoutEffect(() => {
    play(node.current, kind, [{ opacity: 0, scale: '0.96' }, { opacity: 1, scale: '1' }], { duration: DURATION.arrive, easing: EASING.decelerate });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

// A key of the window in a chat (`key`: one of CHAT_KEYS).
function chatKey(ui, key) {
  const card = document.querySelector('.h5-chat-request');
  const active = document.activeElement;
  if (key === 'Escape') { if (ui.actions.chatStop) ui.actions.chatStop(); return; }
  if (key === 'Enter') {
    if (card && active && card.contains(active) && active.matches(CARD_STOPS)) { active.click(); return; }
    const input = document.getElementById('h5-translate-input');
    if (input && input.form) input.form.requestSubmit();
    return;
  }
  const step = key === 'ArrowUp' ? -1 : 1;
  if (card) {
    const stops = [...card.querySelectorAll(CARD_STOPS)].filter(el => !el.disabled && el.getClientRects().length);
    const index = stops.indexOf(active);
    const next = index < 0 ? (step > 0 ? 0 : stops.length - 1) : Math.min(stops.length - 1, Math.max(0, index + step));
    if (stops[next]) stops[next].focus();
    return;
  }
  const list = document.querySelector('.h5-chat-scroll');
  if (list) list.scrollBy(0, step * Math.round(list.clientHeight / 2));
}
const CARD_STOPS = 'button, input[type="radio"], input[type="checkbox"]'; // what the arrows reach in a card: never a text box (it would open the keyboard)

// One tool of the TOOLS block: the page action of the same button of the bottom tools row.
function Tool({ item, state, ui }) {
  if (item.id === 'view') {
    const view = state.viewSwitch;
    const to = view.view === 'chat' ? 'terminal' : 'chat';
    return (
      <IconButton data-tool="view" data-view={view.view} sx={TOOL} {...named(t(SWITCH_TO[to]))} disabled={state.viewBusy || Boolean(view.off)} onClick={() => ui.actions.viewSwitch(to)}>
        <Icon name={to === 'chat' ? 'chatSession' : 'terminalKeyboard'} size={22} />
      </IconButton>
    );
  }
  const icon = <Icon name={item.icon} size={22} />;
  const common = { 'data-tool': item.id, sx: TOOL, ...named(t(item.label)) };
  // Upload: a label of the page's file input (`#h5-image-picker`, Terminal.jsx), so the tap opens the picker natively inside the person's own gesture; h5.js
  // checks the connection on the input's click, as for the row's button.
  if (item.id === 'image') return <IconButton component="label" htmlFor="h5-image-picker" {...common}>{icon}</IconButton>;
  if (item.id === 'keyboard') return <IconButton {...common} aria-pressed={state.osk} onClick={() => ui.actions.key({ action: 'keyboard' })}>{icon}</IconButton>;
  if (item.id === 'draft') return <IconButton {...common} aria-pressed={state.keyboard === 'draft'} onClick={() => ui.actions.key({ action: 'draft' })}>{icon}</IconButton>;
  // A chat's own commands ("/" and "Mention a file"): the list opens at the row's plus (ChatComposer.jsx).
  if (item.id === 'slash') return <IconButton {...common} aria-haspopup="menu" onClick={() => ui.actions.openChatCommands()}>{icon}</IconButton>;
  if (item.id === 'commands') return <IconButton {...common} aria-haspopup="menu" onClick={() => ui.actions.openCommands()}>{icon}</IconButton>;
  // Voice: a click on the page's voice button, which toggles the recording (as the fan's Voice input does).
  if (item.id === 'voice') return <IconButton {...common} onClick={() => { const button = document.getElementById('h5-voice'); if (button) button.click(); }}>{icon}</IconButton>;
  return <IconButton {...common} aria-haspopup="dialog" aria-expanded={state.designOpen} onClick={() => ui.actions.openDesign()}>{icon}</IconButton>;
}

const itemsOf = ids => ids.map(keyById).filter(Boolean);
const MORE_IDS = moreKeys(ALL_KEYS.map(keyId));

function FloatWindow({ ui, state }) {
  const node = useRef(null);
  const [more, setMore] = useState(false);
  const [place, setPlace] = useState(floatPlace);
  const has = name => typeof ui.actions[name] === 'function';
  const voice = document.getElementById('h5-voice');
  const tools = floatTools(toolsEnv(state, has, {
    picker: Boolean(document.getElementById('h5-image-picker')),
    voice: Boolean(voice) && !voice.disabled && !document.documentElement.hasAttribute('data-voice-off'),
  }));
  const chat = state.chat;
  const chatUi = useMemo(() => ({ actions: { key: item => chatKey(ui, item.key) } }), [ui]); // the key pad's buttons and press rules, the chat's meaning
  const press = useKeyPress(chat ? chatUi : ui);
  const size = windowSize({ touch: state.touch, chat, more: more && !chat, moreCount: MORE_IDS.length, tools: tools.length });
  const placing = usePlacing(node, size, (free, box) => windowCentre(place, free, box), state, [state.touch]);
  useArrive(node, 'float-keys');

  // The drag: a press on the top row (not on one of its buttons) carries the window with the finger or the mouse, kept inside the free area; the lift keeps the place.
  const drag = useRef(null);
  const dragDown = event => {
    if (event.button > 0 || event.target.closest('button')) return;
    placing.again(); // the area as it is now
    if (!placing.at.current) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, from: placing.at.current.centre, moved: false, centre: null };
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* the pointer is gone */ }
  };
  const dragMove = event => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    if (!d.moved && Math.hypot(event.clientX - d.x, event.clientY - d.y) < DRAG_SLOP) return;
    if (!d.moved) { d.moved = true; event.currentTarget.setAttribute('data-drag', ''); }
    const { free, size: box } = placing.at.current;
    d.centre = floatPlaceFor({ x: d.from.x + event.clientX - d.x, y: d.from.y + event.clientY - d.y }, free, box).centre;
    node.current.style.translate = `${Math.round(d.centre.x - box.width / 2)}px ${Math.round(d.centre.y - box.height / 2)}px`;
  };
  const dragEnd = keep => event => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    drag.current = null;
    event.currentTarget.removeAttribute('data-drag');
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* already released */ }
    if (keep && d.moved && d.centre) {
      const { free, size: box } = placing.at.current;
      const next = floatPlaceFor(d.centre, free, box).place;
      setFloatPlace(next);
      setPlace(next);
    } else placing.again();
  };

  const latched = !more && Boolean(state.mods && (state.mods.alt || state.mods.shift)); // a latch of the closed part is still on: the button shows it
  const moreLabel = t('More keys');
  const main = MAIN_KEYS.map(id => (id === 'more' ? (
    <ToggleButton key="more" id="h5-float-more" size="small" value="more" selected={more} aria-pressed={more} aria-expanded={more} aria-controls="h5-float-more-keys" {...named(moreLabel)}
      data-latched={latched ? 'true' : undefined} onClick={() => setMore(value => !value)} sx={{ ...CELL_KEY, ...(latched ? { color: 'primary.main' } : null) }}>
      <Icon name="taskMore" size={22} />
    </ToggleButton>
  ) : <KeyButtons key={id} items={itemsOf([id])} state={state} ui={ui} sx={CELL_KEY} />));
  return inPage(
    <Paper ref={node} id="h5-float-keys" role="group" aria-label={t(NAME)} elevation={6} data-chat={chat ? '' : undefined} sx={SURFACE} onMouseDown={event => event.preventDefault()}>
      <Box id="h5-float-head" sx={HEAD} title={t('Drag to move')} onPointerDown={dragDown} onPointerMove={dragMove} onPointerUp={dragEnd(true)} onPointerCancel={dragEnd(false)}>
        <Box className="h5-float-grip" aria-hidden="true" sx={GRIP}><Icon name="grip" size={20} /></Box>
        <Box component="span" id="h5-float-name" sx={TITLE}>{t(NAME)}</Box>
        <Button id="h5-float-hide" size="small" color="primary" aria-label={t('Hide keys and tools')} title={t('Hide keys and tools')} endIcon={<Icon name="close" size={14} />} sx={HIDE}
          onClick={() => setFloatShown(false)}>{t('Hide')}</Button>
      </Box>
      <Box id="h5-float-body" sx={BODY}>
        <Box id="h5-float-keys-block" sx={BLOCK} {...press}>
          {chat ? (
            <Box className="h5-float-grid" role="group" aria-label={t('Keys')} sx={GRID}><KeyButtons items={itemsOf(CHAT_KEYS)} state={state} ui={chatUi} sx={CELL_KEY} /></Box>
          ) : (
            <>
              <Box className="h5-float-grid" role="group" aria-label={t('Terminal keys')} sx={GRID}>{main}</Box>
              {more ? <Box id="h5-float-more-keys" className="h5-float-grid" role="group" aria-label={moreLabel} sx={GRID}><KeyButtons items={itemsOf(MORE_IDS)} state={state} ui={ui} sx={CELL_KEY} /></Box> : null}
            </>
          )}
        </Box>
        {tools.length ? (
          <Box id="h5-float-tools" sx={BLOCK} onPointerDown={tickKey}>
            <Box className="h5-float-grid" role="toolbar" aria-label={t('Tools')} sx={GRID}>{tools.map(item => <Tool key={item.id} item={item} state={state} ui={ui} />)}</Box>
          </Box>
        ) : null}
      </Box>
    </Paper>,
  );
}

// The small group, while Claude asks or a shell's line is away: one row of the keys that answer a choice list or a permission prompt, in a shell with Ctrl+C.
function AskKeys({ ui, state }) {
  const node = useRef(null);
  const press = useKeyPress(ui);
  const keys = askKeys(state.agent);
  const size = askSize(state.touch, keys.length);
  usePlacing(node, size, (free, box) => askCentre(free, box, state.agent), state, [state.touch, keys.length, state.agent]);
  useArrive(node, 'float-ask');
  return inPage(
    <Paper ref={node} id="h5-float-ask" role="group" aria-label={t(state.agent === 'claude' ? 'Keys to answer Claude' : 'Terminal keys')} elevation={6} sx={SURFACE} onMouseDown={event => event.preventDefault()}>
      <Box {...press} sx={{ display: 'flex', p: `${FLOAT.PAD}px` }}><KeyButtons items={itemsOf(keys)} state={state} ui={ui} sx={CELL_KEY} /></Box>
    </Paper>,
  );
}

// `shown`: the window is shown on this device; `ask`: the temporary group is due (float-keys-state.mjs `askShown`).
export function FloatKeys({ ui, shown, ask }) {
  const state = useStore(ui, PICK, shallowEqual);
  if (shown) return <FloatWindow ui={ui} state={state} />;
  return ask ? <AskKeys ui={ui} state={state} /> : null;
}
