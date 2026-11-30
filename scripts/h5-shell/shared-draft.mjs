// The unsent text of a React text box that follows its place across devices ("Drafts" in docs/design/continue-and-drafts.md): the same shared page
// state and the same rules as the terminal's draft box (public/js/continue-drafts.js, `TAContinue.createDrafts`; key `ta-draft:<hash of
// instance|task|terminal>`), so nothing new is registered or synced. The place is named by an engine-neutral `{ instance, task, terminal }`
// (the English coach: `COACH_DRAFT`; an agent chat: the engine's instance id, the task id and the conversation). Used by the English coach
// (scripts/h5-shell/LearnCoach.jsx) and the agent chat (scripts/agent-chat/ui.jsx); both bundles import this one file.
// Behaviour: the text is restored when the box mounts (after leaving, a reload, another device), written at once and then at most every 2 s while
// typing, cleared on send (an empty box), and a draft from another device is put in an empty box; a box with its own text keeps it (the terminal's
// caption and "Use the draft" offer are not drawn here). Without the shared page state (a harness, a pane) nothing is kept.
import { useCallback, useEffect, useRef } from 'react';

export const COACH_DRAFT = Object.freeze({ instance: 'learn-coach', task: 'coach', terminal: 'coach' });

const shared = () => {
  const g = globalThis;
  return g.TAContinue && typeof g.TAContinue.createDrafts === 'function' && g.TAPageState ? { drafts: g.TAContinue, state: g.TAPageState } : null;
};

// `ident`: { instance, task, terminal } or null (nothing kept); `text` and `setText`: the box's state. Returns { blur } for the box's onBlur.
export function useSharedDraft(ident, text, setText) {
  const box = useRef({ value: text }); // what the controller reads and writes as the box's text (it needs an input-like object)
  const controller = useRef(null);
  const setRef = useRef(setText);
  setRef.current = setText;
  const key = ident && ident.instance ? `${ident.instance}|${ident.task}|${ident.terminal}` : '';

  useEffect(() => {
    const kit = key ? shared() : null;
    if (!kit) { controller.current = null; return undefined; }
    const start = box.current.value;
    box.current.value = '';
    const ctl = kit.drafts.createDrafts({
      input: box.current,
      store: kit.state,
      setText: value => { box.current.value = value; setRef.current(value); },
    });
    controller.current = ctl;
    ctl.bind({ ident, pageKey: key });
    const kept = !box.current.value && Boolean(start);
    if (kept) box.current.value = start; // nothing came from the server: the text the box started with stays (a forked chat's text)
    const stop = kit.state.subscribe(() => ctl.changed());
    const hide = () => ctl.flush();
    globalThis.addEventListener('pagehide', hide);
    if (kept) ctl.input();
    return () => {
      globalThis.removeEventListener('pagehide', hide);
      stop();
      ctl.flush();
      if (controller.current === ctl) controller.current = null;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- one controller per place

  // Every change of the box's text that did not come from the controller: typing, or a send (the box emptied).
  useEffect(() => {
    if (box.current.value === text) return;
    box.current.value = text;
    const ctl = controller.current;
    if (!ctl) return;
    if (text === '') ctl.sent(); else ctl.input();
  }, [text]);

  const blur = useCallback(() => { if (controller.current) controller.current.blur(); }, []);
  return { blur };
}
