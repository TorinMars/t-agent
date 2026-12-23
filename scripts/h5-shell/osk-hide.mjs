// When a send folds away the terminal's own on-screen keyboard ("Hiding after a send" in docs/design/page-terminal-and-bottom-bar.md), for h5.js
// (`ui.oskHide`). Pure; test/osk-hide.test.js.

// A session that runs an agent: one message is sent, then the person reads the answer. A plain shell and a notebook are not.
export const runsAgent = agent => Boolean(agent) && agent !== 'notebook';

// A key that reached the terminal while its keyboard is shown. `typed` is how many printable characters were typed on the line since the keyboard was
// shown or since the last Enter. `key`: the name given to `ui.actions.key`; `fromKeyboard`: a key of the terminal's keyboard (only those count as
// typing; an Enter or a Backspace of the function key row counts too); `ctrl`, `alt`: latched when it was pressed. Returns the new count and whether
// the keyboard hides.
export function afterKey(typed, { key, fromKeyboard = false, ctrl = false, alt = false, agent = null }) {
  if (key === 'Backspace') return { typed: Math.max(0, typed - 1), hide: false };
  if (ctrl || alt) return { typed, hide: false }; // a combination, or a new line inside the message
  if (key === 'Enter') return { typed: 0, hide: typed > 0 && runsAgent(agent) }; // nothing typed: a choice in a menu, an empty line
  const printable = key === 'Space' || Array.from(key).length === 1;
  return { typed: fromKeyboard && printable ? typed + 1 : typed, hide: false };
}

// A paste into the terminal counts as typed.
export const afterPaste = (typed, text) => typed + Array.from(String(text || '')).length;

// A send from the draft box. `sent`: the text reached the session (not failed, not held in the box for review); `closeKeyboard`: this send folds the
// system keyboard away (a touch screen without a hardware keyboard); `sameSession`: the session it went to is still the one shown.
export const hidesAfterDraftSend = ({ sent, closeKeyboard, sameSession }) => Boolean(sent && closeKeyboard && sameSession);
