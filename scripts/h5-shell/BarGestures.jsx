import { useEffect } from 'react';
import { pullSheetUp } from './sheet-pull.mjs';
import { NEEDS_STOPS, barSwipeMayStart, onBarArea } from './needs-model.mjs';

// The finger on the phone's bottom bar ("Gestures of the phone" in docs/design/apps-and-navigation.md; "The Needs you sheet" in docs/design/page-attention-needs.md):
// a swipe up that starts on the bar itself pulls the Needs you sheet up from the bottom of the screen. It is the vertical twin of the drawer's edge swipe
// (DrawerGestures.jsx). The touching is sheet-pull.mjs, shared with the swipe up on a chat's composer (ComposerGestures.jsx); here is where it may start.
//
// The bar is the only start (`barSwipeMayStart`, needs-model.mjs): the finger must land on the bar's own area, never on the strip of the system's home
// gesture under it (the bar's bottom padding: the system owns that strip), and never on the terminal or any other content, so an upward drag there scrolls
// as it always did. It is off on the wide layout, while the bar is not drawn (a keyboard is up), while the Needs you sheet is open, and under any
// dialog, sheet, menu, the task drawer or a page that is a modal (T-Attention, Settings).
// The first move that is upward opens the sheet (`ui.actions.openNeeds`; its chunk is asked for when a finger touches the bar, lazy-screens.jsx); from then
// on the finger puts the sheet where it is (BottomSheet.jsx `stops`), and the let-go picks half, full or closed by the position and the speed
// (`releaseStops`). A sheet that is not there yet when the finger lifts (the chunk is slow) simply opens at half. A cancelled touch puts the sheet at its half stop.

// (The Needs you sheet itself does not count: while it is closing, a new swipe may start at once; its own `needsOpen` is checked apart.)
const modalOpen = () => Boolean(document.querySelector('.MuiModal-root:not(.MuiModal-hidden):not(#h5-needs-sheet), #h5-switcher, dialog[open]'));

export function BarGestures({ ui }) {
  useEffect(() => pullSheetUp({
    sheetId: NEEDS_STOPS.id,
    open: () => ui.actions.openNeeds(),
    start: event => {
      const state = ui.get();
      if (state.wide || !ui.actions.openNeeds) return null;
      const nav = document.getElementById('h5-bnav');
      const target = event.target;
      if (!nav || !(target instanceof Element) || !nav.contains(target)) return null;
      const touch = event.touches[0];
      const style = getComputedStyle(nav);
      const onBar = onBarArea(nav.getBoundingClientRect(), parseFloat(style.paddingBottom) || 0, { x: touch.clientX, y: touch.clientY });
      if (!barSwipeMayStart({ wide: state.wide, narrow: !state.wide, barShown: style.display !== 'none', onBar, modalOpen: modalOpen() || Boolean(state.commandBar) || Boolean(state.allApps), needsOpen: Boolean(state.needsOpen) })) return null;
      return {};
    },
  }), [ui]);
  return null;
}
