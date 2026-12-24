// Whether the floating window "Keys and tools" is shown and where it stands ("The floating window: keys and tools" in
// docs/design/page-terminal-mouse-ball.md). Both are kept per device (category hardware in public/js/local-keys.js; through local-keys.mjs), like the mouse
// handle's place and its "shown" switch:
//   SHOWN_KEY `on`: the window is shown (absent: hidden). Per device, not shared: the window stands in for keys a touch screen lacks, so a phone that shows it
//             must not put it over the terminal of a computer with a real keyboard, and hiding it there must not take it from the phone.
//   PLACE_KEY the window's centre as fractions of the free session area, `{"x":0.5,"y":0.8}` (float-keys-model.mjs): a place for the finger on this screen.
// This file imports nothing of the window's geometry (float-keys-model.mjs, which brings the handle's model): the first screen loads it for the gate and the fan.
// The window (FloatKeys.jsx), its gate (FloatKeysGate.jsx) and the fan (MouseBall.jsx, the button's "on" look) follow a change at once through `subscribe`.
import { localGet, localSet } from './local-keys.mjs';

export const SHOWN_KEY = 'h5-float-keys-shown';
export const PLACE_KEY = 'h5-float-keys';

const listeners = new Set();
export function subscribe(listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const changed = () => { for (const listener of [...listeners]) listener(); };

export const floatShown = () => localGet(SHOWN_KEY) === 'on';
export function setFloatShown(on) {
  localSet(SHOWN_KEY, on ? 'on' : null);
  changed();
}
// The fan's button: shown becomes hidden and hidden becomes shown. Returns the new state.
export function toggleFloat() {
  const next = !floatShown();
  setFloatShown(next);
  return next;
}
// The stored place: { x, y }, the window's centre as fractions (0 to 1) of the free area, or null (never moved: the default place). Anything else is null.
export function parseFloatPlace(text) {
  let value = null;
  try { value = typeof text === 'string' ? JSON.parse(text) : null; } catch { value = null; }
  const unit = n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;
  return value && typeof value === 'object' && unit(value.x) && unit(value.y) ? { x: value.x, y: value.y } : null;
}
export const serializeFloatPlace = place => (place ? JSON.stringify({ x: Math.round(place.x * 1000) / 1000, y: Math.round(place.y * 1000) / 1000 }) : null);

// Does the temporary group show? Only in touch input mode, over a terminal that waits at a question ('select' or 'accept'), while the window is hidden.
export const askShown = ({ touch, chat, question, away = false, shown }) => Boolean(touch && !chat && (question || away) && !shown);
export const floatPlace = () => parseFloatPlace(localGet(PLACE_KEY));
export const setFloatPlace = place => { localSet(PLACE_KEY, serializeFloatPlace(place)); };
