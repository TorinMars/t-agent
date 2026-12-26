// When the floating window "Keys and tools" (FloatKeys.jsx, in the mouse handle's chunk) is drawn ("The floating window: keys and tools" in
// docs/design/page-terminal-mouse-ball.md): over the session page, a terminal or a chat, while the window is shown on this device (float-keys-state.mjs; the
// fan's button "Keys and tools" shows and hides it), or, in touch input mode with the window hidden, while the shown terminal waits at a question of Claude's
// (the page's activity state, as the input row reads it: Terminal.jsx `question`) or shows another screen in the place of the prompt it had (`promptAway`, a list
// such as the background tasks), for the small group of keys that answers it. Nothing is drawn, and the
// chunk is not asked for, while neither holds: a page that never shows the window never loads it.
// For the other parts of the page (the input row's plus, where the handle is hidden): `ui.actions.toggleKeysTools()` shows or hides the window, as the fan's
// button does, and `ui.get().keysTools` says whether it is shown on this device.
import { useLayoutEffect, useSyncExternalStore } from 'react';
import { FloatKeysScreen } from './lazy-screens.jsx';
import { askShown, floatShown, subscribe, toggleFloat } from './float-keys-state.mjs';
import { keysWhenAway } from './input-block.mjs';
import { columnStatus } from './session-state.mjs';
import { isApp, shallowEqual } from './store.mjs';
import { useStore } from './use-store.mjs';

const GATE = state => ({
  // A session is on screen: not the empty page, a notebook or the copy view, and no app that takes the terminal's place (as the mouse handle, MouseBall.jsx `covered`, but a chat counts).
  session: !(state.empty || state.notebook || state.copyText !== null || isApp(state, 'maps') || isApp(state, 'learn') || isApp(state, 'protos')),
  touch: state.input !== 'pointer',
  chat: Boolean(state.chat),
  question: columnStatus({ target: state.shownTarget }, { activity: state.terminalActivity }).kind || '',
  away: keysWhenAway({ away: state.promptAway, had: state.terminalPromptHad, agent: state.terminalAgent }),
});

export function FloatKeysGate({ ui }) {
  const gate = useStore(ui, GATE, shallowEqual);
  const shown = useSyncExternalStore(subscribe, floatShown, () => false);
  useLayoutEffect(() => {
    ui.actions.toggleKeysTools = () => toggleFloat();
    return () => { delete ui.actions.toggleKeysTools; };
  }, [ui]);
  useLayoutEffect(() => { ui.set({ keysTools: shown }); }, [ui, shown]);
  const window = gate.session && shown;
  const ask = gate.session && askShown({ touch: gate.touch, chat: gate.chat, question: gate.question, away: gate.away, shown });
  return <FloatKeysScreen ui={ui} shown={window} ask={ask} />;
}
