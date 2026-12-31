// The lazy screen of each app of the registry, by its `page` key (apps-registry.mjs). A bundler needs static import paths, so the registry stays data and this file
// is the one place that names the screens. Each value is a screen of lazy-screens.jsx (its chunk loads when it first opens). App.jsx draws the apps that open
// over the page (`OPEN_APPS`) through `appScreen` by the id of `state.app` ("Built in step 2" in docs/design/apps-built-steps-1-5.md).
import { findApp } from './apps-registry.mjs';
import { AttentionPanel, EditorScreen, EngineProxyScreen, LearnScreen, MeshScreen, ClipboardScreen, MailScreen, MemoriesScreen, NewsScreen, PrototypesScreen, SettingsDrawer, UsageTimeScreen } from './lazy-screens.jsx';

export const APP_SCREENS = {
  attention: AttentionPanel,
  'engine-proxy': EngineProxyScreen,
  mesh: MeshScreen,
  clipboard: ClipboardScreen,
  editor: EditorScreen,
  learn: LearnScreen,
  mail: MailScreen,
  memories: MemoriesScreen,
  news: NewsScreen,
  protos: PrototypesScreen,
  settings: SettingsDrawer,
  'usage-time': UsageTimeScreen,
};

// The lazy screen of an entry (an id, an older id or the entry itself), or null when it has none (a view of the page, the mind maps' script, a native or missing screen).
export function appScreen(app) {
  const entry = typeof app === 'string' ? findApp(app) : app;
  return entry && entry.screen === 'lazy' ? APP_SCREENS[entry.page] || null : null;
}
