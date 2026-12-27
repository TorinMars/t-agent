// What each button of the long-press fan does ("The long-press fan" in docs/design/page-terminal-mouse-ball.md): the page's own actions that the bottom bar, the
// header and the sheets already run, found by name at the moment of the lift (`ui.actions.<name>` is read then, never kept) so the fan and the bars cannot drift
// apart. Scroll, Mouse and Move (the stay-down buttons), Hide the handle and Study mode are not here: they are the handle's own (MouseBall.jsx).
// `fanEnv(ui)` says which functions this page has now (the buttons of the others are left out, not greyed); `runFan(ui, id)` runs one inside the pointerup
// of the lift, so the browser still counts the user activation (the file picker, the clipboard, the microphone).

import { floatShown, toggleFloat } from './float-keys-state.mjs';

// The reference of the task the page shows (`sourceKey|taskId`, as CommandBar.jsx builds it for its New session suggestion), or null.
const shownTask = state => (state.shownTarget && state.shownTarget.sourceKey && state.shownTarget.taskId ? `${state.shownTarget.sourceKey}|${state.shownTarget.taskId}` : null);

// What the page can do right now, for fan-items.mjs `fanContent`. `options.study`: the Learn settings are known and have the field "Study with the handle", on or off (study-session.mjs `available`);
// the button also needs the Learn app itself to be on. `options.studyOn`: the button is switched on (the setting is on and Study mode too).
export function fanEnv(ui, doc = typeof document === 'undefined' ? null : document, options = {}) {
  const state = ui.get();
  const actions = ui.actions;
  const has = name => typeof actions[name] === 'function';
  const el = id => (doc ? doc.getElementById(id) : null);
  const voice = el('h5-voice');
  return {
    touch: state.input !== 'pointer', // the on-screen keyboards and the draft keyboard key are for touch screens
    sessions: state.input === 'pointer' && has('openSwitcher'), // touch input mode has the Recent row instead (RecentStrip.jsx)
    needs: has('openNeeds'),
    newSession: has('addSession') && Boolean(shownTask(state)), // a task is shown: the New session dialog of its "+" (h5.js `addSession`)
    docs: has('openDesign'),
    commands: has('openCommands'),
    voice: Boolean(voice) && !voice.disabled && !(doc && doc.documentElement.hasAttribute('data-voice-off')),
    copy: has('openCopy'),
    width: has('toggleTerminalWidth') && Boolean(state.terminalWidth),
    study: Boolean(options.study) && state.learnEnabled !== false,
    studyOn: Boolean(options.studyOn), // the fan's Study button is switched on (study-session.mjs `mode`)
    floatOn: floatShown(), // the floating window "Keys and tools" is shown on this device (float-keys-state.mjs): its button says so
  };
}

// The function behind each id of fan-items.mjs that is an ordinary page action.
export const FAN_RUN = Object.freeze({
  sessions: ui => ui.actions.openSwitcher(), // the switcher of the Recent sessions button (`#h5-cycle`)
  needs: ui => ui.actions.openNeeds(), // the Needs you sheet
  newSession: ui => { const ref = shownTask(ui.get()); if (ref) ui.actions.addSession(ref, { replaceCurrent: true }); }, // the New session dialog of the shown task, as the "+" of its row; the session made replaces the shown one in Recent
  docs: ui => ui.actions.openDesign(), // the Docs button (`#h5-design`)
  commands: ui => ui.actions.openCommands(), // the Saved commands list (`#h5-commands`; Terminal.jsx registers it)
  draft: ui => ui.actions.key({ action: 'draft' }), // the draft keyboard key
  voice: (ui, doc) => { const button = doc.getElementById('h5-voice'); if (button) button.click(); }, // a click without a pointer toggles, as for a keyboard
  paste: ui => ui.actions.key({ action: 'paste' }), // "Paste text" of the saved commands list
  copy: ui => ui.actions.openCopy(), // the copy view ("Copy text" behind "More" in the session menu)
  width: ui => ui.actions.toggleTerminalWidth(), // Fit to screen and Wide
  esc: ui => ui.actions.key({ key: 'Escape' }), // the Esc key of the key row
  float: () => { toggleFloat(); }, // as `ui.actions.toggleKeysTools` (FloatKeysGate.jsx): the floating window "Keys and tools" (FloatKeys.jsx): shown becomes hidden, hidden becomes shown
  keyboard: ui => ui.actions.key({ action: 'keyboard' }), // the terminal's on-screen keyboard key
  customize: ui => { if (typeof ui.actions.openFanButtons === 'function') ui.actions.openFanButtons(); }, // the dialog "Fan buttons" (FanButtons.jsx)
  settings: ui => ui.actions.openSettings('mouse-handle'), // Settings, "Mouse handle", where the handle's options are (MouseHandleSettings.jsx)
});

// Runs the button `id`; true when it was an ordinary action that ran.
export function runFan(ui, id, doc = typeof document === 'undefined' ? null : document) {
  const run = FAN_RUN[id];
  if (!run) return false;
  run(ui, doc);
  return true;
}
