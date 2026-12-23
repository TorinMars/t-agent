import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import { alpha } from '@mui/material/styles';
import { t } from './common.jsx';
import { Icon } from './Icons.jsx';

// The page's own on-screen keyboard (touch mode), shared by the terminal (`TerminalKeyboard`) and the Learn page (Learn.jsx `LearnKeys`): the layout,
// the layers, Shift / caps lock, the repeat of Backspace and the look. `Keyboard` draws the rows a layout gives it (`rows(layer)`) and hands each key
// to `onKey` (a character, already in upper case while Shift is on, or the `send` name of a key: 'Backspace', 'Space', 'Enter', 'Hide', ...).
// The terminal's keyboard: the "Terminal keyboard" button of row 2 shows and hides it (`state.osk`, set by h5.js); the system keyboard is never opened
// for the terminal (its xterm textarea keeps inputmode="none"). It sits at the bottom of `#h5-bottom`, under row 2, where the system keyboard would be,
// and takes real room in the layout, so the terminal box gets shorter and refits (fewer rows) while it is shown. Every key goes through
// `ui.actions.key` (the same path as the function keys of row 1), so a latched Ctrl / Alt / Shift of row 1 applies to it (Ctrl+C, Ctrl+R).
// The keys are plain buttons that never take the focus: pointerdown is cancelled (no focus, no compatibility mouse events, no text selection), the box has
// `touch-action: none` (no double-tap zoom, no scroll), and the key is sent on pointerdown. Backspace repeats while it is held.
// Layout: a 20-column grid per row (one letter = 2 columns), so the second letter row is indented by half a key, like a phone keyboard.
const LETTERS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const SYMBOLS = {
  num: ['1234567890', '-/:;()$&@"', ".,?!'_~"],
  sym: ['[]{}#%^*+=', '\\|~<>`_-/@', ".,?!'\";"],
};
const LAYER_KEY = {
  abc: { layer: 'num', label: '123', aria: 'Numbers and symbols' },
  num: { layer: 'abc', label: 'ABC', aria: 'Letters' },
  sym: { layer: 'abc', label: 'ABC', aria: 'Letters' },
};
const SHIFT_SLOT = {
  num: { layer: 'sym', label: '#+=', aria: 'More symbols' },
  sym: { layer: 'num', label: '123', aria: 'Numbers and symbols' },
};
const DOUBLE_TAP_MS = 350; // a second Shift tap within this time turns on caps lock
export const REPEAT_DELAY_MS = 400; // also the function key row's (Terminal.jsx `KeyBar`)
export const REPEAT_EVERY_MS = 60;
const RELEASE_WAIT_MS = 400; // a released key whose click does not come (the finger slid off it) still counts as released
// The haptic tick and the key bubble (key-feedback.mjs, a chunk loaded at the first press): on pointerdown (`d` true; not on a held key's repeats) and
// on release. Once the chunk is loaded it is called at once, inside the press, so iOS still counts the tick as part of the person's tap.
let fx;
let fxModule = null;
const withFeel = use => {
  if (fxModule) { try { use(fxModule); } catch { /* the key works without its feel */ } return; }
  (fx || (fx = import('./key-feedback.mjs'))).then(m => { fxModule = m; use(m); }, () => {});
};
const feel = (key, d) => withFeel(m => m.feel(key, d));
// Only the haptic tick, for the key row of the bottom bar (Terminal.jsx `KeyBar`) and Settings → Touch, sound and vibration (`strength`: the one to play, else this
// device's choice; "Vibration on key taps" in docs/design/key-haptics.md).
export const keyTick = strength => withFeel(m => m.tick(strength));
// A pattern of vibrations and pauses in ms (key-feedback.mjs `buzz`): the study bubble's double buzz, its finished word and finished round ("Haptics" in
// docs/design/study-spelling.md).
export const keyBuzz = steps => withFeel(m => m.buzz(steps));

// `start`: the grid column of the first key (2 indents the row by half a key); without it the keys follow the ones before them.
export const chars = (text, start) => Array.from(text).map((ch, index) => ({ ch, col: index === 0 ? start : undefined }));
export const BACKSPACE = { send: 'Backspace', icon: 'keyBackspace', aria: 'Backspace', span: 3, fn: true, repeat: true };
export const SHIFT = { shift: true, span: 3, fn: true };
// The terminal's layout; `last` is the key at the right of the bottom row (Enter for the terminal; Learn puts its Hide there).
export function rowsFor(layer, last = { send: 'Enter', icon: 'keyEnter', aria: 'Enter', span: 5, fn: true }) {
  const bottom = [{ ...LAYER_KEY[layer], span: 5, fn: true }, { send: 'Space', label: t('Space'), span: 10 }, last];
  if (layer === 'abc') {
    return [chars(LETTERS[0]), chars(LETTERS[1], 2), [SHIFT, ...chars(LETTERS[2]), BACKSPACE], bottom];
  }
  const [one, two, three] = SYMBOLS[layer];
  return [chars(one), chars(two), [{ ...SHIFT_SLOT[layer], span: 3, fn: true }, ...chars(three), BACKSPACE], bottom];
}

// The keys' look comes from the theme (also used by the "Try it" keys of Settings → Touch, sound and vibration): the overlays of the dark palette (`action.selected` for a letter, `action.hover` for a function key, a stronger
// white while pressed), the primary colour for Shift / caps lock while on, 6px corners and the MD2 type scale (h6 for a letter, body2 medium for a label).
export const KEY = {
  height: 44, minWidth: 0, p: 0, m: 0, border: 0, borderRadius: 1.5, font: 'inherit', typography: 'h6', fontWeight: 400, lineHeight: 1, color: 'text.primary',
  bgcolor: 'action.selected', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', boxShadow: 1,
  WebkitTapHighlightColor: 'transparent', userSelect: 'none', WebkitUserSelect: 'none', touchAction: 'none',
  // The gaps between the keys belong to the keys (half of each gap to each side: rows 6px apart, keys 4px), as on a phone's own keyboard: a tap in
  // a gap types the nearer key instead of nothing. Ten letter keys in a row are under 44px wide on a phone; this gives each one the most it can have.
  position: 'relative', '&::after': { content: '""', position: 'absolute', inset: '-3px -2px' },
  '&[data-fn]': { bgcolor: 'action.hover', typography: 'body2', fontWeight: 500, lineHeight: 1 },
  '&[aria-pressed="true"]': { bgcolor: theme => alpha(theme.palette.primary.main, theme.palette.action.selectedOpacity), color: 'primary.main', boxShadow: 'inset 0 0 0 1px currentColor' },
  // Press feedback: set on pointerdown, cleared on release; the attribute is set on the DOM node, so a press does not re-render.
  '&[data-down]': { bgcolor: theme => alpha(theme.palette.text.primary, 0.34) },
};

export function TerminalKeyboard({ ui }) {
  return <Keyboard className="h5-osk" id="h5-osk" aria-label={t('Terminal on-screen keyboard')} rows={rowsFor} onKey={key => ui.actions.key({ key, osk: true })} onRelease={() => ui.actions.oskReleased()} />;
}

// `rows(layer)`: the rows of keys of a layer; `onKey(key)`: called with each key (the latest `onKey` is used, also by a held Backspace); the other
// props (id, className, aria-label, sx) go to the box. `onRelease()` (optional): a key with a `send` name was let go, after its click, so a keyboard
// taken away then does not let the rest of the tap land on what lies under it.
export function Keyboard({ rows, onKey, onRelease, sx, ...props }) {
  const keyRef = useRef(onKey);
  keyRef.current = onKey;
  const [layer, setLayer] = useState('abc');
  const [shift, setShiftState] = useState('off'); // 'off' | 'once' (the next letter only) | 'lock' (caps lock)
  const shiftRef = useRef('off');
  const lastShift = useRef(-Infinity);
  const repeat = useRef(0);
  const setShift = value => { shiftRef.current = value; setShiftState(value); };
  const stopRepeat = () => { clearTimeout(repeat.current); repeat.current = 0; };
  const releaseRef = useRef(onRelease);
  releaseRef.current = onRelease;
  const held = useRef(false); // a `send` key was pressed and its release has not been told
  const releaseTimer = useRef(0);
  const released = () => { clearTimeout(releaseTimer.current); held.current = false; releaseRef.current?.(); };
  useEffect(() => () => { stopRepeat(); clearTimeout(releaseTimer.current); }, []);

  const press = item => {
    if (item.shift) {
      const now = performance.now();
      const current = shiftRef.current;
      if (current === 'lock') setShift('off');
      else if (current === 'once' && now - lastShift.current < DOUBLE_TAP_MS) setShift('lock');
      else setShift(current === 'once' ? 'off' : 'once');
      lastShift.current = now;
      return;
    }
    if (item.layer) { setLayer(item.layer); return; }
    if (item.send) { keyRef.current(item.send); return; }
    const upper = layer === 'abc' && shiftRef.current !== 'off';
    keyRef.current(upper ? item.ch.toUpperCase() : item.ch);
    if (shiftRef.current === 'once') setShift('off');
  };
  const down = (event, item) => {
    if (event.button > 0) return;
    event.preventDefault(); // no focus moves, so neither keyboard opens or closes
    event.currentTarget.setAttribute('data-down', '');
    feel(event.currentTarget, 1);
    stopRepeat();
    if (item.click) return; // pressed on click (Hide): a key that takes the keyboard away must not let the rest of the tap land on what lies under it
    press(item);
    if (item.send) { clearTimeout(releaseTimer.current); held.current = true; }
    if (!item.repeat) return;
    const again = () => { press(item); repeat.current = setTimeout(again, REPEAT_EVERY_MS); };
    repeat.current = setTimeout(again, REPEAT_DELAY_MS);
  };
  const up = event => {
    event.currentTarget.removeAttribute('data-down');
    feel(0, 0);
    stopRepeat();
    if (!held.current) return;
    clearTimeout(releaseTimer.current);
    releaseTimer.current = setTimeout(released, RELEASE_WAIT_MS);
  };
  // A click without a pointer before it (a screen reader, a switch device; `detail` is 0) presses the key too.
  const click = (event, item) => {
    if (event.detail === 0 || item.click) press(item);
    if (item.send) released();
  };

  const upper = layer === 'abc' && shift !== 'off';
  return (
    <Box
      role="group" {...props} data-layer={layer} data-shift={shift}
      onMouseDown={event => event.preventDefault()} onContextMenu={event => event.preventDefault()}
      sx={{ display: 'flex', flexDirection: 'column', gap: 0.75, px: 0.5, pt: 1, pb: 0.5, maxWidth: 720, mx: 'auto', touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', ...sx }}
    >
      {rows(layer).map((row, rowIndex) => (
        <Box key={`${layer}-${rowIndex}`} className="h5-osk-row" sx={{ display: 'grid', gridTemplateColumns: 'repeat(20, minmax(0, 1fr))', columnGap: '4px' }}>
          {row.map((item, index) => {
            const shiftOn = item.shift && shift !== 'off';
            const name = item.shift ? t(shift === 'lock' ? 'Caps lock' : 'Shift') : item.aria ? t(item.aria) : undefined;
            const face = item.shift ? <Icon name={shift === 'lock' ? 'keyCapsLock' : 'keyShift'} size={24} />
              : item.icon ? <Icon name={item.icon} size={22} />
                : item.ch ? (upper ? item.ch.toUpperCase() : item.ch) : item.label;
            const data = item.ch ? { 'data-char': item.ch } : item.send ? { 'data-key': item.send } : item.layer ? { 'data-layer': item.layer } : { 'data-shift': '' };
            return (
              <Box
                component="button" type="button" tabIndex={-1} key={item.ch || item.send || item.layer || 'shift'} {...data}
                data-fn={item.fn ? '' : undefined} aria-label={name} title={item.icon || item.shift ? name : undefined}
                aria-pressed={item.shift ? shiftOn : undefined}
                onPointerDown={event => down(event, item)} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up} onPointerLeave={up}
                onClick={event => click(event, item)}
                sx={{ ...KEY, gridColumn: `${item.col || 'auto'} / span ${item.span || 2}`, ...(item.ch ? { fontFamily: 'ui-monospace, Menlo, monospace' } : null) }}
              >{face}</Box>
            );
          })}
        </Box>
      ))}
    </Box>
  );
}
