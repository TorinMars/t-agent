// The one panel of the wide layout ("The panel" in docs/design/page-navigation.md): Settings, an app (`state.app`) or T-Attention. This part knows which one is
// open, keeps them one at a time, says whether the open one was reached from another (it then slides down over the other: PanelDrop.jsx, PanelPlate.jsx) and gives the focus back when the panel closes. The phone layout is not touched.
import { APP_CLOSERS } from './app-doors.mjs';

export const panelOf = state => {
  if (state.settingsOpen) return 'settings';
  if (state.app) return state.app.id;
  return state.attention && state.attention.open ? 'attention' : null;
};

let switching = false;
// Whether the panel that is open (or opening) took the place of another one.
export const isSwitching = () => switching;

export function startPanels(ui, { doc = document, later = run => setTimeout(run, 0), soon = run => queueMicrotask(run) } = {}) {
  let shown = panelOf(ui.get());
  let parts = flags(ui.get());
  let left = null; // the panel closed in this task: opening another one right away is a change of panel
  let last = null; // the control of the page the person was on: not of a panel or a dialog, and not a rail button that a mouse pressed
  let back = null; // where the focus goes when the panel closes: { node, session }
  let apps = Boolean(ui.get().allApps); // the computer's All apps panel is open
  switching = false;
  ui.panelSwitching = isSwitching;

  function flags(state) { return { settings: Boolean(state.settingsOpen), app: state.app ? state.app.id : '', attention: Boolean(state.attention && state.attention.open) }; }
  const closeSettings = () => { if (ui.get().settingsOpen && ui.actions.closeSettings) ui.actions.closeSettings(); };
  const closeAttention = () => { if (ui.get().attention && ui.get().attention.open && ui.actions.closeAttention) ui.actions.closeAttention(); };
  const closeApp = () => { const app = ui.get().app; if (app && ui.actions[APP_CLOSERS[app.id]]) ui.actions[APP_CLOSERS[app.id]](); };

  const outside = node => Boolean(node && node.closest && !node.closest('.MuiModal-root, #h5-mindmap, [role="dialog"], [role="menu"]'));
  const onFocus = event => {
    const node = event.target;
    if (!outside(node)) return;
    if (node.closest('#h5-columns-nav') && !node.matches(':focus-visible')) return;
    last = node;
  };
  doc.addEventListener('focusin', onFocus);

  // At the close, the rail has the focus because of the press that closed the panel (a mouse press leaves it on the button): it is let go at once, before anything
  // else can happen. From then on a rail button that has the focus got it from the person, or has the keyboard focus, and `restore` leaves it there however late it runs.
  const release = held => {
    if (!back || panelOf(ui.get()) || !ui.get().wide || !held || held !== doc.activeElement) return;
    if (held.closest('#h5-columns-nav') && !held.matches(':focus-visible')) held.blur();
  };

  const restore = () => {
    if (!back || panelOf(ui.get()) || ui.get().needsOpen || ui.get().allApps) return;
    const { node, session } = back;
    back = null;
    const active = doc.activeElement;
    // The person, or what closed the panel, has put the focus somewhere else meanwhile: it stays there.
    if (active && active !== doc.body && !active.closest('.h5-layer, #h5-mindmap, #h5-all-apps')) return;
    const moved = session !== ui.get().shownTarget;
    if (!moved && node && node.isConnected && !node.closest('[inert]')) node.focus({ preventScroll: true });
    else if (ui.actions.focusTerminal) ui.actions.focusTerminal();
  };

  const check = () => {
    const state = ui.get();
    const before = parts;
    parts = flags(state);
    const next = panelOf(state);
    // All apps on a computer, opened over the session page, gives the focus back by the same rule (AllApps.jsx turns MUI's own return off then). Over a panel it is
    // MUI's. It comes a moment after the close (`later`): until the page has drawn the close, the dialog still holds the focus.
    const listed = Boolean(state.allApps);
    if (listed !== apps) {
      apps = listed;
      if (listed && state.wide && next === null) back = { node: last, session: state.shownTarget };
      else if (!listed && state.wide && next === null) later(restore);
    }
    if (next !== shown) {
      if (next === null) {
        switching = false;
        left = shown;
        const held = doc.activeElement;
        // The focus goes back as the close starts (the panel is still on its way up, inert: PanelDrop.jsx), so what is typed then reaches the page. The late
        // half is for what is not there yet. A phone's page is a modal that still holds the focus here: only the late half.
        soon(() => { left = null; release(held); if (ui.get().wide) restore(); });
        later(restore);
      } else {
        switching = shown !== null || left !== null;
        if (!switching) back = { node: last, session: state.shownTarget };
      }
      shown = next;
    } else if (next === null && back && !state.needsOpen) later(restore); // the Needs you sheet that took over from a panel is gone
    if (!state.wide) return;
    // One at a time: what has just opened closes the others.
    if (parts.settings && !before.settings) { closeApp(); closeAttention(); }
    else if (parts.app && parts.app !== before.app) { closeSettings(); closeAttention(); }
    else if (parts.attention && !before.attention) { closeSettings(); closeApp(); }
  };
  const stop = ui.subscribe(check);
  return { stop() { stop(); doc.removeEventListener('focusin', onFocus); } };
}
