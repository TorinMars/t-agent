import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import { useTheme } from '@mui/material/styles';
import { t } from './common.jsx';
import { Icon } from './Icons.jsx';

// The page's own on-screen keyboard (touch mode), shared by the terminal (`TerminalKeyboard`) and the Learn page (Learn.jsx `LearnKeys`): the layout,
// the layers, Shift / caps lock, the repeat of Backspace and the look. `Keyboard` draws the rows a layout gives it (`rows(layer)`) and hands each key
// to `onKey` (a character, already in upper case while Shift is on, or the `send` name of a key: 'Backspace', 'Space', 'Enter', 'Hide', ...).
// The terminal's keyboard: the "Terminal keyboard" button of row 2 shows and hides it (`state.osk`, set by h5.js); the system keyboard is never opened
// for the terminal (its xterm textarea keeps inputmode="none"). It sits at the bottom of `#h5-bottom`, under row 2, where the system keyboard would be,
// and takes real room in the layout, so the terminal box gets shorter and refits (fewer rows) while it is shown (over the prompt it floats instead,
// Terminal.jsx `OskFloat`). Its height is that of its rows: never stretched to the system keyboard's. Every key goes through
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
const ENTER = { send: 'Enter', icon: 'keyEnter', aria: 'Enter', span: 5, fn: true };
// The full layout; `last` is the key at the right of the bottom row (Learn puts its Hide there).
export function rowsFor(layer, last = ENTER) {
  const bottom = [{ ...LAYER_KEY[layer], span: 5, fn: true }, { send: 'Space', label: t('Space'), span: 10 }, last];
  if (layer === 'abc') {
    return [chars(LETTERS[0]), chars(LETTERS[1], 2), [SHIFT, ...chars(LETTERS[2]), BACKSPACE], bottom];
  }
  const [one, two, three] = SYMBOLS[layer];
  return [chars(one), chars(two), [{ ...SHIFT_SLOT[layer], span: 3, fn: true }, ...chars(three), BACKSPACE], bottom];
}

// The terminal's own layout: the same letter and symbol rows; the bottom row has `/`, `-` and `.` beside Space.
function terminalRows(layer) {
  const bottom = [{ ...LAYER_KEY[layer], span: 3, fn: true }, { ch: '/' }, { send: 'Space', label: t('Space'), span: 8 }, { ch: '-' }, { ch: '.' }, { ...ENTER, span: 3 }];
  return [...rowsFor(layer).slice(0, 3), bottom];
}

// The keys' look, from `theme.osk` (also used by the "Try it" keys of Settings → Touch, sound and vibration): flat, no shadow, the terminal's font;
// function keys quieter with the page's font for their labels, Enter the one coloured key, Shift / caps lock in the primary colour while on.
export const KEY = theme => ({
  height: theme.osk.key, minWidth: 0, p: 0, m: 0, border: 0, borderRadius: theme.osk.radius, fontFamily: theme.osk.font, fontSize: theme.osk.letter, fontWeight: 400,
  letterSpacing: 0, lineHeight: 1, color: 'text.primary', bgcolor: theme.osk.fill, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
  boxShadow: 'none', WebkitTapHighlightColor: 'transparent', userSelect: 'none', WebkitUserSelect: 'none', touchAction: 'none',
  // The gaps between the keys belong to the keys (half of each gap to each side), as on a phone's own keyboard: a tap in a gap types the nearer key
  // instead of nothing. Ten letter keys in a row are under 44px wide on a phone; this gives each one the most it can have.
  position: 'relative', '&::after': { content: '""', position: 'absolute', inset: `${-theme.osk.rowGap / 2}px ${-theme.osk.keyGap / 2}px` },
  '&[data-fn]': { bgcolor: theme.osk.fnFill, color: 'text.secondary' },
  '&[data-fn]:not([data-char])': { fontFamily: theme.typography.fontFamily, fontSize: theme.osk.label, fontWeight: 500 },
  '&[data-key="Space"]': { fontFamily: theme.typography.fontFamily, fontSize: theme.osk.space, letterSpacing: '0.08em', color: 'text.disabled' },
  '&[data-key="Enter"], &[aria-pressed="true"]': { bgcolor: theme.osk.tint, color: 'primary.main' },
  // Press feedback: set on pointerdown, cleared on release; the attribute is set on the DOM node, so a press does not re-render.
  '&[data-down]': { bgcolor: theme.osk.down },
});

// `top` (optional): what is drawn over the rows, inside the keyboard (the row of terminal keys, key-pad.jsx `OskKeys`).
export function TerminalKeyboard({ ui, top }) {
  return <Keyboard className="h5-osk" id="h5-osk" aria-label={t('Terminal on-screen keyboard')} rows={terminalRows} top={top} onKey={key => ui.actions.key({ key, osk: true })} onRelease={() => ui.actions.oskReleased()} />;
}

// `rows(layer)`: the rows of keys of a layer; `onKey(key)`: called with each key (the latest `onKey` is used, also by a held Backspace); the other
// props (id, className, aria-label, sx) go to the box, `top` is drawn over the rows. `onRelease()` (optional): a key with a `send` name was let go, after its click, so a keyboard
// taken away then does not let the rest of the tap land on what lies under it.
export function Keyboard({ rows, onKey, onRelease, top, sx, ...props }) {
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
      // The surface is the terminal's, over the whole width; the keys stay a phone's width in the middle of a wide one.
      sx={[theme => ({
        display: 'flex', flexDirection: 'column', boxSizing: 'border-box', bgcolor: theme.osk.surface, borderTop: 1, borderColor: 'divider',
        px: `max(${theme.osk.padX}px, calc(50% - 360px))`, pt: top ? '2px' : `${theme.osk.rowGap}px`, pb: `${theme.osk.padBottom}px`,
        touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none',
      }), sx || null]}
    >
      {top}
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: theme => `${theme.osk.rowGap}px` }}>
      {rows(layer).map((row, rowIndex) => (
        <Box key={`${layer}-${rowIndex}`} className="h5-osk-row" sx={{ display: 'grid', gridTemplateColumns: 'repeat(20, minmax(0, 1fr))', columnGap: theme => `${theme.osk.keyGap}px` }}>
          {row.map((item, index) => {
            const shiftOn = item.shift && shift !== 'off';
            const name = item.shift ? t(shift === 'lock' ? 'Caps lock' : 'Shift') : item.aria ? t(item.aria) : undefined;
            const face = item.shift ? <FaceIcon name={shift === 'lock' ? 'keyCapsLock' : 'keyShift'} />
              : item.icon ? <FaceIcon name={item.icon} />
                : item.ch ? (upper ? item.ch.toUpperCase() : item.ch) : item.label;
            const data = item.ch ? { 'data-char': item.ch } : item.send ? { 'data-key': item.send } : item.layer ? { 'data-layer': item.layer } : { 'data-shift': '' };
            return (
              <Box
                component="button" type="button" tabIndex={-1} key={item.ch || item.send || item.layer || 'shift'} {...data}
                data-fn={item.fn ? '' : undefined} aria-label={name} title={item.icon || item.shift ? name : undefined}
                aria-pressed={item.shift ? shiftOn : undefined}
                onPointerDown={event => down(event, item)} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up} onPointerLeave={up}
                onClick={event => click(event, item)}
                sx={[KEY, { gridColumn: `${item.col || 'auto'} / span ${item.span || 2}` }]}
              >{face}</Box>
            );
          })}
        </Box>
      ))}
      </Box>
    </Box>
  );
}

function FaceIcon({ name }) {
  const theme = useTheme();
  return <Icon name={name} size={theme.osk.icon} />;
}
