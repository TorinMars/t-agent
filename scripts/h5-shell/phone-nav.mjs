// Where a phone goes from its navigation drawer ("Phone drawer" in docs/design/page-navigation.md): a choice in the drawer's rail (NavRail.jsx) or in the
// Listen mini bar (ListenDock.jsx) closes the drawer and shows the destination. One destination at a time: the page that is open goes away first (Settings,
// T-Attention, the one open app), and Sessions is the terminal page itself. Choosing the destination that is shown only closes the drawer. "Apps" opens the
// bottom sheet of every app (AllApps.jsx) over whatever is shown.
import { phoneView } from './nav-model.mjs';
import { APP_DOORS } from './app-doors.mjs';
import { showSessions } from './app-open.mjs';
import { LAYER_IDS } from './layers-model.mjs';
import { chooseLayer } from './layers-actions.mjs';
import { noteAppOpened } from './apps-recent.mjs';
import { isApp } from './store.mjs';

export const phoneViewOf = state => phoneView({ settingsOpen: state.settingsOpen, attentionOpen: Boolean(state.attention && state.attention.open), app: state.app });

export function goToPhoneView(ui, view) {
  if (ui.actions.closeTasks) ui.actions.closeTasks();
  if (view === 'apps') { if (ui.actions.openAllApps) ui.actions.openAllApps(); return; }
  if (ui.actions.closeAllApps) ui.actions.closeAllApps();
  if (phoneViewOf(ui.get()) === view) return;
  // Inside the phone apps Settings is the app's native screen: the page stays as it is under it (h5.js openSettings).
  if (view === 'settings' && ui.actions.settingsInApp && ui.actions.settingsInApp()) { ui.actions.openSettings(); return; }
  showSessions(ui);
  if (view === 'sessions') return;
  if (view === 'attention') { if (ui.actions.openAttention) ui.actions.openAttention(); return; }
  if (LAYER_IDS.includes(view)) { chooseLayer(ui, view); return; }
  if (APP_DOORS[view] && !isApp(ui.get(), view) && ui.actions[APP_DOORS[view]]) { ui.actions[APP_DOORS[view]](); noteAppOpened(view); }
}
