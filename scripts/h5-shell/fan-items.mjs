// What the long-press fan of the mouse handle holds ("The long-press fan" in docs/design/page-terminal-mouse-ball.md): the fixed order of its buttons, their
// names, the line under the name (where else the function lives), the colour group and the icon, and which of them this page has now. Pure (no React, no DOM):
// `fanContent(env)` takes what the page can do (`env`, built by fan-actions.mjs `fanEnv`) and returns the buttons of the two arcs and of the column. A function
// the page, the engine or the device does not have is left out, never greyed. English; the page translates the words (public/js/i18n-zh-ui.js).
//
// Groups (the colours are `theme.handleFan` in theme.mjs, one hue per kind, no red): tool = the handle's tools (blue), view = text and view (green),
// input = typing and sending (amber), app = T-Agent's places (teal), handle = the handle itself (slate).
//   stay: a button that works with the moving finger (Scroll, Mouse, Move): chosen by staying on it 300 ms, then the same touch carries on as that tool.
//   Everything else is chosen by lifting the finger on it.

// The buttons of the arcs, in their fixed order: the first five fill the inner arc, the next eight the outer one. `needs` names what the page must have.
export const ARC_ITEMS = Object.freeze([
  { id: 'scroll', label: 'Scroll', note: 'Stay on it, then drag up or down', group: 'tool', icon: 'fanScroll', stay: true },
  { id: 'mouse', label: 'Mouse', note: 'Stay on it: the ball comes out', group: 'tool', icon: 'mouseBall', stay: true },
  { id: 'sessions', label: 'Recent sessions', note: 'Also a swipe up from the bottom rows', group: 'app', icon: 'cycleSessions', needs: 'sessions' },
  { id: 'needs', label: 'Needs you', note: 'What is waiting for you', group: 'app', icon: 'attention', needs: 'needs' },
  { id: 'newSession', label: 'New session', note: 'Starts a session in this task', group: 'app', icon: 'add', needs: 'newSession' },
  { id: 'docs', label: 'Docs and files', note: 'Also in Keys and tools', group: 'app', icon: 'designDoc', needs: 'docs' },
  { id: 'commands', label: 'Saved commands', note: 'Also in Keys and tools', group: 'input', icon: 'commands', needs: 'commands' },
  { id: 'customize', label: 'Customize buttons', note: 'Choose what each button does', group: 'handle', icon: 'edit' },
  { id: 'voice', label: 'Voice input', note: 'Also in Keys and tools', group: 'input', icon: 'voice', needs: 'voice' },
  { id: 'paste', label: 'Paste', note: 'Sends the clipboard', group: 'input', icon: 'paste' },
  { id: 'copy', label: 'Copy text', note: 'Opens the copy view', group: 'view', icon: 'copy', needs: 'copy' },
  { id: 'width', label: 'Terminal width', note: 'Fit to screen or Wide', group: 'view', icon: 'columnWidth', needs: 'width' },
  // The floating window "Keys and tools" (FloatKeys.jsx): a switch, shown or hidden (2026-12-24, the owner: it took the place of Esc, which the window has
  // and which can be put back in any slot). `env.floatOn` marks it `on` (the white ring) and its label reads "Hide keys and tools".
  { id: 'float', label: 'Keys and tools', note: 'A floating window over the session', group: 'input', icon: 'fanKeys' },
]);

// The functions that are not in a slot of the default fan but can be put in one ("Customizable buttons" in docs/design/page-terminal-mouse-ball.md).
export const EXTRA_ITEMS = Object.freeze([
  { id: 'esc', label: 'Esc', note: 'Sends Escape to the terminal', group: 'input', icon: null, text: 'Esc' },
  { id: 'draft', label: 'Draft keyboard', note: 'Also in Keys and tools', group: 'input', icon: 'draftKeyboard', needs: 'touch' },
]);
// Every function a slot of the arcs can run: the default ones in their default order, then the others. A function can be in one slot only.
export const FUNCTION_ITEMS = Object.freeze([...ARC_ITEMS, ...EXTRA_ITEMS]);
export const itemById = id => FUNCTION_ITEMS.find(item => item.id === id) || null;

// The column of the handle's own buttons on the opposite edge, top to bottom. "Study mode" (the study bubble, "The entry" in docs/design/study-spelling.md) is the
// fifth button, always there while the Learn app is on and its settings have the field "Study with the handle" (`env.study`; on or off: the first choice switches the setting on); omitted, not greyed, like every function the page lacks, when not. Since step 2 it
// is the on/off switch of Study mode ("Opening the bubble: by hand only" in the same file): `env.studyOn` marks it `on` and says so in its note.
export const COLUMN_ITEMS = Object.freeze([
  { id: 'hide', label: 'Hide the handle', note: 'Undo, or Settings › General › Touch, sound and vibration', group: 'handle', icon: 'fanHide' },
  { id: 'move', label: 'Move the handle', note: 'Stay on it, then drag it anywhere', group: 'handle', icon: 'fanMove', stay: true },
  { id: 'study', label: 'Study mode', note: 'Spell words with tiles while you wait', group: 'app', icon: 'learn', needs: 'study' },
  { id: 'settings', label: 'Handle settings', note: 'The handle’s options in Settings', group: 'handle', icon: 'setting' },
  { id: 'keyboard', label: 'Terminal keyboard', note: 'Show or hide', group: 'input', icon: 'terminalKeyboard', needs: 'touch' },
]);

export const GROUP_NAMES = Object.freeze({
  tool: 'The handle’s tools', view: 'Text and view', input: 'Typing and sending', app: 'T-Agent places', handle: 'The handle itself',
});

// The buttons this page has now. `env`: { touch, sessions, needs, newSession, docs, commands, voice, copy, width, floatOn } (booleans; a missing one counts as absent,
// except that a missing `touch` counts as a computer). `layout`: the person's own order of the arcs, a list of function ids (fan-layout.mjs `parseLayout`;
// absent: the default order, `ARC_ITEMS`); the arcs hold what is in it that this page has, in its order, so a function the page lacks is left out and the
// buttons after it move up. Returns { arc, column }, each a list of the item records above, in order.
export function fanContent(env = {}, layout = null) {
  const has = item => !item.needs || Boolean(env[item.needs]);
  const slots = Array.isArray(layout) ? layout.map(itemById).filter(Boolean) : ARC_ITEMS;
  const state = item => (item.id === 'study' && env.studyOn ? { ...item, on: true, note: STUDY_ON_NOTE } : item.id === 'float' && env.floatOn ? { ...item, on: true, label: FLOAT_ON_LABEL, note: FLOAT_ON_NOTE } : item);
  return { arc: slots.filter(has).map(state), column: COLUMN_ITEMS.filter(has).map(state) };
}
export const STUDY_ON_NOTE = 'On. Tap to switch it off';
export const FLOAT_ON_LABEL = 'Hide keys and tools';
export const FLOAT_ON_NOTE = 'Shown. Choose it again to hide it';

// The text the pill shows under the name of a button: a stay-down button says how it is chosen, the others where else the function lives.
export const noteOf = item => item.note;

// The one list of the buttons the layout draws: the arcs then the column (the same order as `layoutFan(...).points`).
export const flatItems = content => [...content.arc, ...content.column];
