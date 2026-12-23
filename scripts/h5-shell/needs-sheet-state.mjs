// The open state of the Needs you sheet and what starts it besides the bar's swipe ("The Needs you sheet" in docs/design/page-attention-needs.md): the actions
// `openNeeds`, `closeNeeds` and `toggleNeeds` (the store's `needsOpen`), the keyboard shortcut (Cmd or Ctrl+Shift+Y) and the one-time tip. The sheet itself is
// NeedsSheet.jsx (a lazy chunk); the swipe is BarGestures.jsx.
import { needsTotal } from './attention-browser-requests.mjs';
import { isShownChatRequest } from './attention-model.mjs';
import { isNeedsShortcut, needsTipDue } from './needs-model.mjs';
import { isApp } from './store.mjs';
import { readShared, writeShared } from './shared-store.mjs';

// The tip was shown to this person: a shared page choice (the same on every device and engine; "Key audit" in docs/design/shared-page-state.md), set once and never cleared.
export const NEEDS_TIP_KEY = 'h5-needs-tip';
export const TIP_TEXT = 'Swipe up on the bar for what needs you';
const TIP_DELAY_MS = 1500; // after the first count: the page has settled
const TIP_MS = 10000;

// `t`: the translator; `apple`: Cmd instead of Ctrl.
export function startNeeds(ui, { t = text => text, apple = false, doc = document } = {}) {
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
    writeShared(NEEDS_TIP_KEY, '1'); // a person who has opened it needs no tip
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

  // The one-time tip: a feedback capsule "Swipe up on the bar for what needs you" the first time something needs the person on a phone, once per person.
  let tipTimer = 0;
  let tipShown = false;
  // While the chat that is shown waits on a request there is no tip, also for the other things that wait, and one that is up goes: it would lie over
  // the chat the person is answering.
  const onScreen = s => ((s.attention && s.attention.items) || []).filter(item => isShownChatRequest(item, s, doc.visibilityState !== 'hidden')).length;
  const count = s => (onScreen(s) ? 0 : needsTotal(s.attention && s.attention.needs, s.browserRequests));
  const due = s => needsTipDue({ seen: false, count: count(s), narrow: !s.wide, touch: s.input === 'touch' });
  const seen = () => readShared(NEEDS_TIP_KEY) === '1';
  const maybeTip = () => {
    if (tipShown || tipTimer || !due(ui.get())) return; // the cheap checks first: this runs on every change of the page
    if (seen()) { tipShown = true; return; }
    tipTimer = setTimeout(() => {
      tipTimer = 0;
      const now = ui.get();
      if (now.needsOpen || modalOpen() || (now.notices && now.notices.length) || !due(now)) return; // not now (a dialog, or another notice: "The bar has changed" and this tip take turns): the next change looks again
      if (seen()) { tipShown = true; return; }
      tipShown = true;
      writeShared(NEEDS_TIP_KEY, '1');
      ui.notify(t(TIP_TEXT), 'info', { key: 'needs-tip', ms: TIP_MS, action: { label: 'OK', run: () => {} } });
    }, TIP_DELAY_MS);
  };
  const stopSubscribe = ui.subscribe(() => {
    const s = ui.get();
    const now = others(s);
    if (now && !otherOpen && s.wide && s.needsOpen) ui.actions.closeNeeds();
    otherOpen = now;
    if (ui.dismissNotices && (s.notices || []).some(notice => notice.key === 'needs-tip') && onScreen(s)) ui.dismissNotices('needs-tip');
    if (!tipShown) maybeTip();
  });
  maybeTip();
  return { stop() { doc.removeEventListener('keydown', onKey, true); stopSubscribe(); clearTimeout(tipTimer); } };
}
