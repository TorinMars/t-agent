// The doors from a list of apps to an app or a session (CommandBar.jsx, AllApps.jsx; "Built in step 4" and "Built in step 5" in docs/design/apps-built-steps-1-5.md): what a
// tap on an app or a session does after the bar or the page has closed. The page that is open (Settings, T-Attention, the open app, the columns view) goes away first.
import { APP_CLOSERS, APP_DOORS } from './command-index.mjs';
import { noteAppOpened } from './apps-recent.mjs';

// An app's door, its native screen in the Android app (`opens: 'native'`: h5.js `openNativeApp`), or its settings page for an app with no page of its own (`action`: { id, opens, settingsId },
// the shape of `actionOf` in command-index.mjs).
export function openApp(ui, action) {
  const state = ui.get();
  if (state.settingsOpen && ui.actions.closeSettings) ui.actions.closeSettings();
  if (state.attention && state.attention.open && ui.actions.closeAttention) ui.actions.closeAttention();
  // A phone: the app may be chosen over the page of another one (the drawer's Apps sheet), which goes away first. (The wide layout's panels do it: panels.mjs.)
  if (!state.wide && state.app && state.app.id !== action.id && ui.actions[APP_CLOSERS[state.app.id]]) ui.actions[APP_CLOSERS[state.app.id]]();
  if (action.opens === 'page' && ui.actions[APP_DOORS[action.id]]) ui.actions[APP_DOORS[action.id]]();
  else if (action.opens === 'native' && ui.actions.openNativeApp) ui.actions.openNativeApp(action.id);
  else if (action.settingsId) ui.actions.openSettings(action.settingsId);
  noteAppOpened(action.id);
}

// The settings of an app that has a page: Settings opens on them (the page that is open goes away first). A no-op for an app with nothing to open.
export function openAppSettings(ui, app) {
  if (!app.settingsId) return;
  const state = ui.get();
  if (state.attention && state.attention.open && ui.actions.closeAttention) ui.actions.closeAttention();
  if (state.app && ui.actions[APP_CLOSERS[state.app.id]]) ui.actions[APP_CLOSERS[state.app.id]]();
  ui.actions.openSettings(app.settingsId);
}

// A session or a task is on the Sessions page: the page that is open goes away first.
export function showSessions(ui) {
  const state = ui.get();
  if (state.settingsOpen && ui.actions.closeSettings) ui.actions.closeSettings();
  if (state.attention && state.attention.open && ui.actions.closeAttention) ui.actions.closeAttention();
  if (state.app && ui.actions[APP_CLOSERS[state.app.id]]) ui.actions[APP_CLOSERS[state.app.id]]();
}
