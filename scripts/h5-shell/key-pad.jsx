// The terminal keys of the page, one table and one way to press them, for every place that draws them: the key row of the bottom bar (Terminal.jsx `KeyBar`)
// and the floating window "Keys and tools" (FloatKeys.jsx). `KEYS` are the keys the person presses (Esc, the four arrows, Enter, Backspace), `MORE_KEYS` the
// rest (Tab, the latched Ctrl / Alt / Shift, Ctrl+C, Home, End, Page up / down, Insert, Delete) ("Key row" in docs/design/page-terminal-and-bottom-bar.md).
// Every key is sent by `ui.actions.key(item)` (h5.js: `sendKey` and `TerminalKeys.encode`, the one-shot latches of Ctrl, Alt and Shift), so both places send
// the same bytes by the same rules. Keys with `icon` draw that icon from `Icons.jsx` (Ant Design Official Icon Library, see "UI icons" in AGENTS.md) and need
// `aria` (the English accessible name, also used as the title). The self-drawn Tab and Shift outlines are drawn a little larger (`iconSize`) so they look as
// big as the filled arrows. Keys without an icon (the set has none that fits Ctrl, Alt, Ins or ^C) keep a short text label in the same size and weight.
import { useEffect, useRef } from 'react';
import Box from '@mui/material/Box';
import { alpha } from '@mui/material/styles';
import Button from '@mui/material/Button';
import ToggleButton from '@mui/material/ToggleButton';
import { t } from './common.jsx';
import { TOUCH } from './theme.mjs';
import { Icon } from './Icons.jsx';
import { REPEAT_DELAY_MS, REPEAT_EVERY_MS, keyTick } from './Osk.jsx';

export const KEYS = [
  { key: 'Escape', label: 'Esc', aria: 'Escape' },
  { key: 'ArrowLeft', icon: 'keyArrowLeft', aria: 'Left arrow' }, { key: 'ArrowDown', icon: 'keyArrowDown', aria: 'Down arrow' }, { key: 'ArrowUp', icon: 'keyArrowUp', aria: 'Up arrow' }, { key: 'ArrowRight', icon: 'keyArrowRight', aria: 'Right arrow' },
  { key: 'Enter', icon: 'keyEnter', aria: 'Enter' }, { key: 'Backspace', icon: 'keyBackspace', aria: 'Backspace' },
];
export const MORE_KEYS = [
  { key: 'Tab', icon: 'keyTab', aria: 'Tab key', iconSize: 26 }, { modifier: 'ctrl', label: 'Ctrl' }, { modifier: 'alt', label: 'Alt' }, { modifier: 'shift', icon: 'keyShift', aria: 'Shift', iconSize: 26 },
  { shortcut: 'ctrl-c', label: '^C', aria: 'Send Ctrl+C' },
  { key: 'Home', label: 'Home', aria: 'Home' }, { key: 'End', label: 'End', aria: 'End' }, { key: 'PageUp', label: 'PgUp', aria: 'Page up' }, { key: 'PageDown', label: 'PgDn', aria: 'Page down' }, { key: 'Insert', label: 'Ins', aria: 'Insert' },
  { key: 'Delete', label: 'Del', aria: 'Delete' },
];
export const ALL_KEYS = [...KEYS, ...MORE_KEYS];
// One name for each key of the table: the key name, the modifier or the shortcut.
export const keyId = item => item.key || item.modifier || item.shortcut;
export const keyById = id => ALL_KEYS.find(item => keyId(item) === id) || null;

// A key: flat, drawn 36px high with 8px corners (`::before`) inside a 44px-high target, so a finger still hits it; the latched Ctrl / Alt /
// Shift in the primary colour with its selected overlay. A press shows the hover overlay and the ripple, clipped to the drawn key.
const KEY_FACE = { content: '""', position: 'absolute', zIndex: -1, inset: '4px 2px', borderRadius: 2, bgcolor: 'action.hover' };
export const KEY = {
  flex: '0 0 auto', minWidth: 44, height: 44, px: 1, py: 0, border: 0, borderRadius: 2, position: 'relative', isolation: 'isolate', color: 'text.primary',
  typography: 'body2', fontWeight: 500, lineHeight: 1, textTransform: 'none', bgcolor: 'transparent',
  '&::before': KEY_FACE, '&:hover, &.Mui-selected:hover': { bgcolor: 'transparent' }, '&:hover::before': { bgcolor: 'action.selected' },
  '& .MuiTouchRipple-root': { inset: '4px 2px', borderRadius: 2 },
  '&.Mui-selected, &[aria-pressed="true"]': { bgcolor: 'transparent', color: 'primary.main' },
  '&.Mui-selected::before, &[aria-pressed="true"]::before': { bgcolor: theme => alpha(theme.palette.primary.main, theme.palette.action.selectedOpacity) },
};

// Each key ticks on its press (pointerdown, once per press; the arrows and Backspace repeat while held, below) as strongly as Settings → Touch, sound and vibration says for this
// device, like the keys of the page's own keyboard (Osk.jsx `keyTick`; "Vibration on key taps" in docs/design/key-haptics.md).
export const tickKey = event => { if (event.button <= 0 && event.target.closest && event.target.closest('button')) keyTick(); };
// Holding an arrow or Backspace repeats it, with the timing of the on-screen keyboard's Backspace (Osk.jsx). A key is pressed by its click, so a scroll of
// the row (the pointer is cancelled or moves away) presses nothing; a key held until its first repeat has pressed already, and its click is dropped.
const REPEAT_KEYS = new Set(['ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowRight', 'Backspace']);
const HOLD_SLOP = 10;

// The buttons of `items` (records of the table above), each with the look `sx` (`KEY` by default): a latch (Ctrl, Alt, Shift) is a toggle that shows
// `state.mods`, every other key a plain button. A click sends the key.
export function KeyButtons({ items, state, ui, sx = KEY }) {
  return items.map(item => {
    const name = item.aria ? t(item.aria) : undefined;
    const common = { key: item.aria || item.label, size: 'small', 'aria-label': name, title: name, translate: item.translate, sx };
    const face = item.icon ? <Icon name={item.icon} size={item.iconSize || 22} /> : item.label;
    const data = item.key ? { 'data-key': item.key } : item.modifier ? { 'data-modifier': item.modifier } : { 'data-shortcut': item.shortcut };
    if (item.modifier) {
      const on = Boolean(state.mods && state.mods[item.modifier]);
      return <ToggleButton {...common} {...data} value={item.modifier} selected={on} aria-pressed={on} onClick={() => ui.actions.key(item)}>{face}</ToggleButton>;
    }
    return <Button {...common} {...data} variant="text" color="inherit" onClick={() => ui.actions.key(item)}>{face}</Button>;
  });
}

// The press rules of a box of keys, as the props of that box: the tick on each press, the repeat of a held arrow or Backspace, and the dropped click of a key
// that has repeated. The mouse down is stopped, so a press keeps the focus where it is (it neither opens nor closes the on-screen keyboard).
export function useKeyPress(ui) {
  const hold = useRef({ timer: 0, fired: false, x: 0, y: 0 });
  const stop = () => { clearTimeout(hold.current.timer); hold.current.timer = 0; };
  useEffect(() => stop, []);
  const down = event => {
    tickKey(event);
    stop();
    hold.current.fired = false;
    const button = event.button <= 0 && event.target.closest ? event.target.closest('button[data-key]') : null;
    const item = button ? ALL_KEYS.find(entry => entry.key === button.dataset.key) : null;
    if (!item || !REPEAT_KEYS.has(item.key)) return;
    hold.current.x = event.clientX;
    hold.current.y = event.clientY;
    const again = () => { hold.current.fired = true; ui.actions.key(item); hold.current.timer = setTimeout(again, REPEAT_EVERY_MS); };
    hold.current.timer = setTimeout(again, REPEAT_DELAY_MS);
  };
  const move = event => { if (hold.current.timer && Math.hypot(event.clientX - hold.current.x, event.clientY - hold.current.y) > HOLD_SLOP) stop(); };
  return {
    onMouseDown: event => event.preventDefault(), onPointerDown: down, onPointerMove: move, onPointerUp: stop, onPointerCancel: stop, onPointerLeave: stop,
    onClickCapture: event => { if (hold.current.fired) { hold.current.fired = false; event.stopPropagation(); event.preventDefault(); } },
  };
}

// The row of terminal keys on top of the terminal's own keyboard (Osk.jsx `TerminalKeyboard`), drawn where the key row of the bottom bar is not on
// screen (a touch screen with the input row over the prompt or docked): Esc, Tab, Ctrl, Alt, the arrows and "Hide keyboard". Text and icons without a
// fill, sharing the width (under 44px wide on a phone, as the owner's design; 44px high with the `::after`). The keys, the latches and the repeat of a
// held arrow are this file's, so they send what the key row sends.
// Tab is the key's name here, in every language (the dictionary's "Tab" is a browser tab): `translate: 'no'`.
const OSK_LEFT = [keyById('Escape'), { ...keyById('Tab'), icon: undefined, aria: undefined, label: 'Tab', translate: 'no' }, keyById('ctrl'), keyById('alt')];
const OSK_ARROWS = ['ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowRight'].map(id => ({ ...keyById(id), iconSize: 18 }));
const OSK_KEY = theme => ({
  flex: '1 1 0', minWidth: 0, width: 'auto', height: theme.osk.topRow, minHeight: theme.osk.topRow, p: 0, m: 0, border: 0, borderRadius: theme.osk.radius, position: 'relative',
  color: 'text.secondary', fontFamily: theme.typography.fontFamily, fontSize: theme.osk.label, fontWeight: 500, letterSpacing: 0, lineHeight: 1, textTransform: 'none', bgcolor: 'transparent',
  [TOUCH]: { minWidth: 0, minHeight: theme.osk.topRow }, // not the theme's 44px box: the `::after` makes the target that high
  '&::after': { content: '""', position: 'absolute', inset: '-2px 0' },
  '&:hover': { bgcolor: 'transparent' }, '&:active': { bgcolor: theme.osk.down },
  '&.Mui-selected, &.Mui-selected:hover, &[aria-pressed="true"]': { bgcolor: theme.osk.tint, color: 'primary.main' },
});
const OSK_SEPARATOR = <Box component="span" aria-hidden="true" sx={{ flex: '0 0 1px', alignSelf: 'center', height: 16, mx: '2px', bgcolor: 'divider' }} />;

export function OskKeys({ state, ui }) {
  const press = useKeyPress(ui);
  const hide = t('Hide keyboard');
  return (
    <Box className="h5-osk-keys" role="toolbar" aria-label={t('Terminal keys')} {...press} sx={{ display: 'flex' }}>
      <KeyButtons items={OSK_LEFT} state={state} ui={ui} sx={OSK_KEY} />
      {OSK_SEPARATOR}
      <KeyButtons items={OSK_ARROWS} state={state} ui={ui} sx={OSK_KEY} />
      {OSK_SEPARATOR}
      {/* Hidden by its click, so the rest of the tap lands on nothing under it. */}
      <Button data-hide="" size="small" variant="text" color="inherit" aria-label={hide} title={hide} onClick={() => ui.actions.rowKeyboard(null)} sx={OSK_KEY}>
        <Icon name="down" size={18} />
      </Button>
    </Box>
  );
}
