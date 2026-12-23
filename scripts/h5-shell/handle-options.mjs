// The options of the terminal's mouse handle, kept per device ("Handle options" in docs/design/page-terminal-mouse-ball.md). Each is a choice for this
// device's screen and fingers, not synced (category hardware in public/js/local-keys.js; through local-keys.mjs). Their switches are in Settings, General,
// "Touch, sound and vibration", section "Mouse handle" (MouseHandleSettings.jsx), and the fan's "Hide the handle" writes SHOWN_KEY.
//   PROGRAM_KEY `off`: the mouse ball always selects in the page (absent: a program with mouse reporting gets the mouse, "Mouse ball sends the mouse to programs").
//   SHOWN_KEY  `off` hides the handle (absent: shown). A hidden handle also hides its fan; the switch "Show the mouse handle" brings it back, as does the
//              Undo of the capsule that "Hide the handle" shows.
//   FAN_KEY    `off`: a long press picks the handle up to move it, as before the fan (absent: a long press opens the fan, "Long press shows all actions").
//   STUDY_KEY  `on`: the fan's Study button is switched on (Study mode: the handle's blue disc and ring, and a tap on the handle opens the bubble; "Opening the bubble: by hand only" in
//              docs/design/study-spelling.md); absent: off. Only used while the Learn setting "Study with the handle" is on.
//   FADE_KEY   `off`: the resting handle stays fully visible (absent: it fades to 35% after 3 seconds untouched, "Fade when idle"; idle-fade.mjs).
//   OPENS_KEY  how many times the fan has opened on this device: the first three show every label for a moment.
import { localGet, localSet } from './local-keys.mjs';

export const PROGRAM_KEY = 'h5-mouse-ball-program';
export const SHOWN_KEY = 'h5-mouse-handle-shown';
export const FAN_KEY = 'h5-handle-fan';
export const FADE_KEY = 'h5-handle-fade';
export const OPENS_KEY = 'h5-handle-fan-opens';
export const STUDY_KEY = 'h5-study-mode';
export const OPTIONS_EVENT = 'h5-handle-options';

export const programOn = () => localGet(PROGRAM_KEY) !== 'off';
export const handleShown = () => localGet(SHOWN_KEY) !== 'off';
export const fanOn = () => localGet(FAN_KEY) !== 'off';
export const fadeIdle = () => localGet(FADE_KEY) !== 'off';
export const studyMode = () => localGet(STUDY_KEY) === 'on';
export const fanOpens = () => localGet(OPENS_KEY);

// The handle follows a change of an option at once (MouseBall.jsx listens), whoever made it: the fan's Hide, its Undo, a switch in Settings.
function announce() {
  try { if (typeof window !== 'undefined' && window.dispatchEvent) window.dispatchEvent(new Event(OPTIONS_EVENT)); } catch { /* nothing listens */ }
}
export const setProgramOn = on => localSet(PROGRAM_KEY, on ? null : 'off'); // MouseBall.jsx reads it at each use
export function setHandleShown(on) {
  localSet(SHOWN_KEY, on ? null : 'off');
  announce();
}
export function setFanOn(on) {
  localSet(FAN_KEY, on ? null : 'off');
  announce();
}
export function setFadeIdle(on) {
  localSet(FADE_KEY, on ? null : 'off');
  announce();
}
export const setStudyMode = on => localSet(STUDY_KEY, on ? 'on' : null);
export const countOpen = opens => localSet(OPENS_KEY, String(Math.min(99, (Number.parseInt(opens, 10) || 0) + 1)));
