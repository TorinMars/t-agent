// The open state of the Needs you sheet and what starts it ("The Needs you sheet" in docs/design/page-attention-needs.md): the actions `openNeeds`,
// `closeNeeds` and `toggleNeeds` (the store's `needsOpen`) and the keyboard shortcut (Cmd or Ctrl+Shift+Y). The sheet itself is NeedsSheet.jsx (a lazy chunk).
// A wide screen opens it from the rail's badge or the shortcut; a phone reaches the same rows on the T-Attention page, from the drawer's rail.
import { isNeedsShortcut } from './needs-model.mjs';
import { isApp } from './store.mjs';

// `apple`: Cmd instead of Ctrl.
export function startNeeds(ui, { apple = false, doc = document } = {}) {
  // (This sheet itself does not count: while it is closing, the person may open it again at once.)
  // The search and command bar and the All apps page count at once, before their chunks have drawn them.
  // Nor does T-Attention's panel of a wide screen: the two take turns.
  const modalOpen = () => Boolean(ui.get().commandBar) || Boolean(ui.get().allApps) || Boolean(doc.querySelector(`.MuiModal-root:not(.MuiModal-hidden):not(#h5-needs-sheet)${ui.get().wide ? ':not(#h5-attention-sheet)' : ''}, dialog[open]`));
  let opener = null; // the control that opened the side sheet of a wide screen: the focus goes back to it when the sheet closes
  ui.actions.openNeeds = () => {
    const state = ui.get();
    if (state.needsOpen) return;
    if (state.wide) {
      const active = doc.activeElement;
      opener = active && active !== doc.body ? active : null;
      // A wide screen shows one side sheet at a time: T-Attention's panel, the file viewer and the file tree make way.
      if (state.attention && state.attention.open && ui.actions.closeAttention) ui.actions.closeAttention();
      if (state.design && state.design.open && ui.actions.closeDesign) ui.actions.closeDesign();
      if (state.files && state.files.open && ui.actions.closeFiles) ui.actions.closeFiles();
    }
    ui.set({ needsOpen: true });
  };
  ui.actions.closeNeeds = () => {
    const back = opener;
    opener = null;
    if (!ui.get().needsOpen) return;
    ui.set({ needsOpen: false });
    if (!ui.get().wide || !back || !back.isConnected) return;
    const active = doc.activeElement;
    if (active && active !== doc.body && !active.closest('#h5-needs-sheet')) return;
    back.focus({ preventScroll: true });
  };
  ui.actions.toggleNeeds = () => { if (ui.get().needsOpen) ui.actions.closeNeeds(); else ui.actions.openNeeds(); };

  // The side sheet and T-Attention's panel, the file viewer and the file tree take the same place: opening one of them closes this one.
  const others = s => Boolean((s.attention && s.attention.open) || (s.design && s.design.open) || (s.files && s.files.open));
  let otherOpen = others(ui.get());
  // Cmd or Ctrl+Shift+Y, in the capture phase (also inside the terminal): it opens and closes the sheet; another dialog or menu keeps its keys.
  const onKey = event => {
    if (!isNeedsShortcut(event, apple)) return;
    const state = ui.get();
    if (isApp(state, 'maps') || (!state.needsOpen && modalOpen())) return;
    event.preventDefault();
    event.stopPropagation();
    ui.actions.toggleNeeds();
  };
  doc.addEventListener('keydown', onKey, true);

  const stopSubscribe = ui.subscribe(() => {
    const s = ui.get();
    const now = others(s);
    if (now && !otherOpen && s.wide && s.needsOpen) ui.actions.closeNeeds();
    otherOpen = now;
  });
  return { stop() { doc.removeEventListener('keydown', onKey, true); stopSubscribe(); } };
}
